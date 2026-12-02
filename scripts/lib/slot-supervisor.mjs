/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone Node ESM script. */
import { constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, rename, rm, realpath, readFile } from 'node:fs/promises'
import { join, relative, sep, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { issueProfileTicket } from './slot-control.mjs'

async function exists(path) {
  try { await lstat(path); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

const profileCopy = { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true, preserveTimestamps: true }

export async function importClosedProfile(source, home) {
  const from = await realpath(source)
  const rel = relative(from, home)
  const overlaps = path => !path || (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path))
  if (overlaps(rel) || overlaps(relative(home, from))) {
    throw new Error('The import source must be outside the slot home and its ancestors.')
  }
  if (!(await exists(join(from, 'chat.db')))) throw new Error('Choose an ati profile containing chat.db.')
  if (await exists(join(from, 'SingletonLock'))) throw new Error('Quit the source desktop before importing its profile.')
  const destination = join(home, 'profile')
  if (await exists(destination)) throw new Error('The slot home already contains a profile.')
  const scratch = await mkdtemp(join(home, 'import-'))
  try {
    // Older desktops and CLI processes have no portable Chromium singleton
    // marker. Recheck every copied entry, including directory membership, to
    // reject changes made by another writer during this one-time cold import.
    const copied = new Map()
    const stamp = async path => {
      const stat = await lstat(path, { bigint: true })
      return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
    }
    await cp(from, scratch, { ...profileCopy, filter: async path => {
      copied.set(path, await stamp(path))
      return true
    } })
    for (const [path, before] of copied) {
      if (await stamp(path) !== before) throw new Error('Source profile changed during import. Close all ati writers and retry.')
    }
    await rename(scratch, destination)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function superviseSlots({ home, sourceDir, control, stageRelease, stagePreviewRelease, skipInitialTest = false, resolveLaunch, launch, pollMs = 750 }) {
  const profile = join(home, 'profile')
  const checkpoint = join(home, 'pre-switch-profile')
  const lockFile = join(home, 'profile.lock')
  const receipt = join(home, 'activation.receipt')
  const release = slot => join(home, 'slots', slot)
  let current

  async function boot(slot, { probeProfile, directory = release(slot), trialTicket } = {}) {
    const { executable, args } = await resolveLaunch(directory)
    const ticket = trialTicket ?? randomUUID()
    if (!probeProfile) issueProfileTicket(lockFile, ticket)
    const child = launch({ executable, args, cwd: directory, slot, home, ticket, lockFile, receipt: trialTicket && receipt,
      profile: probeProfile || profile, probe: Boolean(probeProfile) })
    try {
      await child.ready
      return child
    } catch (error) {
      await child.discard()
      throw error
    }
  }

  // Invalidate delayed launches as well as waiting for a former writer to exit.
  // The durable trial is set before moving any data, and cleared after recovery.
  async function recover() {
    for (;;) {
      try {
        issueProfileTicket(lockFile, randomUUID())
        break
      } catch (error) {
        if (error.errcode !== 5) throw error
        control.phase('recovering', 'Waiting for the previous desktop to release its profile')
        await delay(750)
      }
    }
    const { trial } = control.read()
    if (trial) {
      const published = await exists(receipt) && await readFile(receipt, 'utf8') === control.trialTicket()
      if (published) {
        control.commit(trial)
      } else if (await exists(checkpoint)) {
        await rm(profile, { recursive: true, force: true })
        await rename(checkpoint, profile)
      }
      control.clearTrial()
    }
    if (control.read().active && !await exists(profile)) throw new Error('The selected slot profile is missing.')
    await rm(checkpoint, { recursive: true, force: true })
    await rm(receipt, { force: true })
    await mkdir(profile, { recursive: true, mode: 0o700 })
  }

  async function startSelected(slot) {
    const selected = await boot(slot)
    try {
      await selected.commit()
      return selected
    } catch (error) {
      await selected.drainAfterCommitError()
      throw error
    }
  }

  async function prepare(slot, skipTest) {
    control.phase('building', slot)
    const workspace = await mkdtemp(join(home, 'candidate-'))
    const directory = join(workspace, 'release')
    const scratch = join(workspace, 'probe')
    try {
      if (skipTest) {
        await stagePreviewRelease({ sourceDir, releaseDir: directory, finalDir: release(slot) })
      } else {
        await stageRelease({ sourceDir, releaseDir: directory })
        control.phase('probing', slot)
        await mkdir(scratch)
        const probe = await boot(slot, { probeProfile: scratch, directory })
        try {
          const reply = await probe.handoff()
          if (reply.type !== 'exit') throw new Error('Probe did not finish cleanly')
        } finally {
          await probe.discard()
        }
      }
      if (await exists(release(slot))) {
        await resolveLaunch(release(slot))
        await rm(release(slot), { recursive: true })
      }
      await rename(directory, release(slot))
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  }

  async function releaseCurrent() {
    for (;;) {
      const reply = await current.handoff()
      if (reply.type === 'exit') {
        current = undefined
        return
      }
      control.phase('waiting', String(reply.reason || 'Desktop is busy'))
      await delay(Math.max(pollMs, 1000))
    }
  }

  async function upgrade(previous, skipTest) {
    const next = previous === 'A' ? 'B' : 'A'
    await prepare(next, skipTest)
    if (current) await releaseCurrent()
    control.phase('switching', next)
    await recover()
    const ticket = randomUUID()
    control.beginTrial(next, ticket)
    try {
      await rename(profile, checkpoint)
      await cp(checkpoint, profile, profileCopy)
      const candidate = await boot(next, { trialTicket: ticket })
      try {
        await candidate.commit()
        if (await readFile(receipt, 'utf8') !== ticket) throw new Error('Invalid activation receipt.')
        control.commit(next)
        current = candidate
      } catch (error) {
        await candidate.drainAfterCommitError()
        throw error
      }
    } catch (error) {
      await recover()
      const { active } = control.read()
      if (active) current = await startSelected(active)
      throw error
    }
    await rm(receipt, { force: true })
    await rm(checkpoint, { recursive: true, force: true })
  }

  control.reset()
  await mkdir(join(home, 'slots'), { recursive: true })
  await recover()
  const { active } = control.read()
  if (active) {
    current = await startSelected(active)
  } else {
    await upgrade(null, skipInitialTest)
  }
  control.phase('running')
  while (current && !current.closed) {
    await delay(pollMs)
    if (current.closed) break
    const request = control.take()
    if (!request) continue
    try {
      if (request === 'stop') await releaseCurrent()
      else if (request === 'update' || request === 'update-preview') {
        await upgrade(control.read().active, request === 'update-preview')
      } else throw new Error(`Unknown slot request: ${request}`)
      if (current) control.phase('running')
    } catch (error) {
      if (!current || current.closed) throw error
      control.phase('running', error.message)
      console.error('Slot request failed:', error.message)
    }
  }
  control.phase('stopped')
}
