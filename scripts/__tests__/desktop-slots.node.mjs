/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone Node ESM tests. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { claimSupervisor, openSlotControl, issueProfileTicket } from '../lib/slot-control.mjs'
import { importClosedProfile, superviseSlots } from '../lib/slot-supervisor.mjs'

function runCli(home, ...args) {
  return spawnSync(process.execPath, ['scripts/desktop-slots.mjs', ...args], {
    env: { ...process.env, ATI_SLOT_HOME: home }, encoding: 'utf8'
  })
}

async function environment(t) {
  const home = await mkdtemp(join(tmpdir(), 'ati-slot-test-'))
  const owner = claimSupervisor(home)
  const control = openSlotControl(home)
  control.setSource(process.cwd())
  t.after(async () => {
    control.close()
    owner.close()
    await rm(home, { recursive: true, force: true })
  })
  const opened = []
  const probes = []
  const failures = {}
  let busy = 0
  const launch = ({ slot, probe, profile, ticket, lockFile, receipt }) => {
    let closed = false
    let lease
    const close = () => {
      closed = true
      lease?.close()
      lease = undefined
    }
    return {
      ready: (async () => {
        if (probe) { probes.push(slot); return }
        lease = new DatabaseSync(lockFile)
        lease.exec('BEGIN IMMEDIATE')
        assert.equal(lease.prepare('SELECT ticket FROM lease').get().ticket, ticket)
        const data = join(profile, 'fixture')
        if (failures.boot) {
          failures.boot = false
          await writeFile(data, 'incompatible migration')
          throw new Error('bad schema')
        }
        opened.push([slot, await readFile(data, 'utf8').catch(() => '')])
      })(),
      async commit() {
        assert.equal(closed, false)
        if (failures.presentation) {
          failures.presentation = false
          throw new Error('presentation failed')
        }
        if (receipt) await writeFile(receipt, ticket)
        if (failures.ack) {
          failures.ack = false
          await writeFile(join(profile, 'fixture'), 'new user write')
          throw new Error('lost ack')
        }
      },
      drainAfterCommitError: close,
      async handoff() {
        if (!probe && busy) {
          busy--
          await writeFile(join(profile, 'fixture'), 'last active write')
          return { type: 'ati:busy', reason: 'chat run' }
        }
        close()
        return { type: 'exit' }
      },
      discard: close,
      get closed() { return closed }
    }
  }
  const start = ({ stagePreviewRelease, skipInitialTest } = {}) => superviseSlots({
    home, sourceDir: home, control, launch, stagePreviewRelease, skipInitialTest, pollMs: 2,
    resolveLaunch: async dir => ({ executable: dir, args: [] }),
    stageRelease: async ({ releaseDir }) => {
      if (failures.build) throw new Error('tests failed')
      await mkdir(releaseDir)
    }
  })
  const until = async match => {
    for (let i = 0; i < 1500; i++) {
      if (match(control.read())) return
      await delay(4)
    }
    throw new Error(JSON.stringify(control.read()))
  }
  return { home, control, start, until, failures, opened, probes, setBusy: () => { busy = 1 } }
}

test('manual preview opens A once; the next update must pass the normal build and probe', async t => {
  const { start, control, until, failures, opened, probes } = await environment(t)
  let previewBuilds = 0
  const preview = async ({ releaseDir }) => { previewBuilds++; await mkdir(releaseDir) }
  const options = { stagePreviewRelease: preview, skipInitialTest: true }
  const running = start(options)
  await until(s => s.active === 'A' && s.phase === 'running')
  assert.deepEqual(probes, [])
  failures.build = true
  control.enqueue('update')
  await until(s => s.phase === 'running' && s.detail === 'tests failed')
  assert.equal(control.read().active, 'A')
  failures.build = false
  control.enqueue('update')
  await until(s => s.active === 'B' && s.phase === 'running')
  control.enqueue('stop')
  await running
  const reopened = start(options)
  await until(s => s.phase === 'running')
  assert.deepEqual(opened.map(([slot]) => slot), ['A', 'B', 'B'])
  assert.deepEqual(probes, ['B'])
  assert.equal(previewBuilds, 1)
  control.enqueue('stop')
  await reopened
})

test('preview updates rebuild each inactive slot from current edits and leave the next update test-gated', async t => {
  const { start, control, until, home, failures, probes, opened, setBusy } = await environment(t)
  const stagePreviewRelease = async ({ sourceDir, releaseDir }) => {
    const version = await readFile(join(sourceDir, 'working-version'), 'utf8')
    await mkdir(releaseDir)
    await writeFile(join(releaseDir, 'version'), version)
  }
  const running = start({ stagePreviewRelease })
  const at = slot => until(s => s.phase === 'running' && s.active === slot)
  const update = (...args) => {
    const result = runCli(home, 'update', ...args)
    assert.equal(result.status, 0, result.stderr)
  }
  await at('A')
  failures.build = true
  update('--skip-test')
  await until(s => s.active === 'A' && s.phase === 'running' && s.detail.includes('working-version'))
  assert.deepEqual(opened, [['A', '']])
  await writeFile(join(home, 'working-version'), 'first edit')
  setBusy()
  update('--skip-test')
  await until(s => s.phase === 'waiting' && s.detail === 'chat run')
  await at('B')
  assert.equal(await readFile(join(home, 'slots/B/version'), 'utf8'), 'first edit')
  assert.deepEqual(opened.at(-1), ['B', 'last active write'])

  update()
  await until(s => s.active === 'B' && s.phase === 'running' && s.detail === 'tests failed')
  await writeFile(join(home, 'working-version'), 'second edit')
  update('--skip-test')
  await at('A')
  assert.equal(await readFile(join(home, 'slots/A/version'), 'utf8'), 'second edit')
  assert.deepEqual(probes, ['A'])
  control.enqueue('stop')
  await running
})

test('skip-test composes with from-profile on start and is rejected on status and stop', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ati-slot-cli-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const source = join(home, 'missing-source')
  for (const args of [
    ['start', '--skip-test', '--from-profile', source],
    ['start', '--from-profile', source, '--skip-test']
  ]) {
    const result = runCli(home, ...args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /ENOENT.*missing-source/)
  }
  for (const command of ['status', 'stop']) {
    const result = runCli(home, command, '--skip-test')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Unknown option '--skip-test'/)
  }
})

test('a legacy supervisor rejects fast updates and can still receive a normal update', async t => {
  const { home, control } = await environment(t)
  control.phase('running')
  // A legacy supervisor can reopen a home previously used by a newer supervisor.
  const legacy = new DatabaseSync(join(home, 'control.sqlite'))
  legacy.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run('source', process.cwd())
  legacy.close()
  const fast = runCli(home, 'update', '--skip-test')
  assert.equal(fast.status, 1)
  assert.match(fast.stderr, /pnpm slots stop/)
  assert.match(fast.stderr, /pnpm slots start/)
  assert.equal(control.read().request, null)
  const regular = runCli(home, 'update')
  assert.equal(regular.status, 0, regular.stderr)
  assert.equal(control.read().request, 'update')
})

test('A to B to A carries final writes, rejects duplicate requests, and restores a failed trial', async t => {
  const { home, control, start, until, failures, opened, setBusy } = await environment(t)
  const running = start()
  const at = slot => until(s => s.active === slot && s.phase === 'running')
  await at('A')
  failures.build = true
  control.enqueue('update')
  assert.throws(() => control.enqueue('update'))
  await until(s => s.phase === 'running' && s.detail === 'tests failed')
  assert.deepEqual(opened, [['A', '']])
  failures.build = false
  failures.boot = true
  setBusy()
  control.enqueue('update')
  await until(s => s.phase === 'waiting' && s.detail === 'chat run')
  await until(s => s.phase === 'running' && s.detail === 'bad schema')
  assert.deepEqual(opened.at(-1), ['A', 'last active write'])
  failures.presentation = true
  control.enqueue('update')
  await until(s => s.active === 'A' && s.phase === 'running' && s.detail === 'presentation failed')
  failures.ack = true
  control.enqueue('update')
  await at('B')
  assert.deepEqual(opened.at(-1), ['B', 'new user write'])
  await writeFile(join(home, 'profile', 'fixture'), 'B change')
  control.enqueue('update')
  await at('A')
  assert.deepEqual(opened.at(-1), ['A', 'B change'])
  control.enqueue('stop')
  await running
  assert.equal(control.read().phase, 'stopped')
})

test('a new supervisor restores an interrupted trial before booting the committed slot', async t => {
  const { home, control, start, until, opened } = await environment(t)
  assert.equal(claimSupervisor(home), null)
  const lock = join(home, 'profile.lock')
  issueProfileTicket(lock, 'old')
  const profile = join(home, 'profile')
  await mkdir(profile)
  await writeFile(join(profile, 'fixture'), 'committed data')
  control.commit('B')
  control.beginTrial('A', 'candidate')
  await rename(profile, join(home, 'pre-switch-profile'))
  await mkdir(profile)
  await writeFile(join(profile, 'fixture'), 'partial')
  const running = start()
  await until(s => s.phase === 'running')
  assert.deepEqual(opened, [['B', 'committed data']])
  assert.equal(control.read().trial, null)
  control.enqueue('stop')
  await running
})

test('first-boot import publishes a cold copy and never replaces an existing profile', async t => {
  const { home } = await environment(t)
  const source = await mkdtemp(join(tmpdir(), 'ati-source-profile-'))
  t.after(() => rm(source, { recursive: true, force: true }))
  await writeFile(join(source, 'chat.db'), 'history')
  await writeFile(join(source, 'SingletonLock'), 'owner')
  await assert.rejects(importClosedProfile(source, home), /Quit the source/)
  await rm(join(source, 'SingletonLock'))
  await importClosedProfile(source, home)
  await writeFile(join(source, 'chat.db'), 'later')
  assert.equal(await readFile(join(home, 'profile', 'chat.db'), 'utf8'), 'history')
  await assert.rejects(importClosedProfile(source, home), /already contains/)
})
