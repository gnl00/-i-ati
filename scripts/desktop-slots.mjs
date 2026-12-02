/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone Node ESM script. */
import { mkdir, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { claimSupervisor, openSlotControl } from './lib/slot-control.mjs'
import { launchDesktop } from './lib/slot-child.mjs'
import { importClosedProfile, superviseSlots } from './lib/slot-supervisor.mjs'
import { stageRelease, stagePreviewRelease, resolveReleaseLaunch } from './lib/slot-release.mjs'

async function main() {
  const args = process.argv.slice(2)
  const command = args[0] && !args[0].startsWith('-') ? args.shift() : 'start'
  if (!['start', 'update', 'status', 'stop'].includes(command)) {
    throw new Error('Usage: pnpm slots start [--skip-test] [--from-profile PATH] | update [--skip-test] | status | stop')
  }
  const options = {}
  if (command === 'start' || command === 'update') options['skip-test'] = { type: 'boolean' }
  if (command === 'start') options['from-profile'] = { type: 'string' }
  const { values } = parseArgs({ args, options })
  const seed = values['from-profile']
  if (seed === '') throw new Error('--from-profile requires a path.')
  const directory = resolve(process.env.ATI_SLOT_HOME || join(homedir(), '.ati', 'desktop-slots'))
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const home = await realpath(directory)
  const sourceDir = await realpath(dirname(dirname(fileURLToPath(import.meta.url))))
  const rel = relative(sourceDir, home)
  if (rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))) {
    throw new Error('Choose a slot home outside the checkout.')
  }
  // Reserve this directory for controller-owned releases and recovery files.
  const entries = await readdir(home)
  if (!entries.includes('control.sqlite') && entries.some(entry => entry !== 'supervisor.lock')) {
    throw new Error('Choose an empty directory for the slot home.')
  }
  const owner = claimSupervisor(home)
  const control = openSlotControl(home)
  try {
    if (command === 'status') {
      console.log(JSON.stringify({ home, supervisorRunning: !owner, ...control.read() }, null, 2))
    } else if (command === 'start') {
      if (!owner) throw new Error('The slot supervisor is already running.')
      control.setSource(sourceDir)
      if (seed) {
        if (control.read().active || control.read().trial) throw new Error('Profile import is only available before the first boot.')
        await importClosedProfile(seed, home)
      }
      try {
        await superviseSlots({
          home, sourceDir, control, stageRelease, stagePreviewRelease, skipInitialTest: values['skip-test'],
          resolveLaunch: resolveReleaseLaunch, launch: launchDesktop
        })
      } catch (error) {
        control.phase('failed', error.message)
        throw error
      }
    } else {
      if (owner) throw new Error('Start the desktop with pnpm slots start first.')
      if (control.source() && control.source() !== sourceDir) {
        throw new Error(`The running desktop builds from ${control.source()}. Run the command in that checkout.`)
      }
      const skipTest = values['skip-test']
      control.enqueue(skipTest ? 'update-preview' : command)
      console.log(`Queued ${command}${skipTest ? ' --skip-test' : ''}. Use pnpm slots status to see the result.`)
    }
  } finally {
    control.close()
    owner?.close()
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
