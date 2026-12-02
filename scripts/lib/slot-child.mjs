/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone Node ESM script. */
import { spawn } from 'node:child_process'

export function launchDesktop({ executable, args, cwd, slot, profile, probe, home, ticket, lockFile, receipt }) {
  const env = { ...process.env, ATI_SLOT_HOME: home, ATI_SLOT: slot, ATI_SLOT_MODE: probe ? 'probe' : 'active',
    ATI_SLOT_TICKET: ticket || '', ATI_SLOT_PROFILE_LOCK: lockFile }
  if (receipt) env.ATI_SLOT_RECEIPT = receipt
  else delete env.ATI_SLOT_RECEIPT
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(executable, [...args, `--user-data-dir=${profile}`], {
    cwd, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  })
  let closed = false
  const exit = new Promise(resolve => {
    child.once('close', (code, signal) => {
      closed = true
      resolve({ code, signal })
    })
  })
  // Every exchange installs its listener before sending the request. The only
  // unsolicited message, startup readiness, is registered synchronously on spawn.
  function exchange(expected, request, deadline = 60_000) {
    return new Promise((resolve, reject) => {
      let released = false
      const finish = (error, result) => {
        clearTimeout(timer)
        child.off('message', message)
        child.off('close', onClose)
        child.off('error', onError)
        if (error) reject(error)
        else resolve(result)
      }
      const message = value => {
        if (value?.type === 'ati:released') released = true
        if (value?.type === 'ati:error') finish(new Error(value.reason || 'Desktop startup failed'))
        else if (expected.includes(value?.type)) finish(null, value)
      }
      const onClose = (code, signal) => {
        if (expected.includes('exit') && released && code === 0) finish(null, { type: 'exit' })
        else finish(new Error(`Slot ${slot} exited (${signal ?? code})`))
      }
      const onError = error => finish(error)
      const timer = setTimeout(() => finish(new Error(`Slot ${slot} timed out waiting for ${expected.join(' / ')}`)), deadline)
      child.on('message', message)
      child.once('close', onClose)
      child.once('error', onError)
      if (closed) onClose(child.exitCode, child.signalCode)
      else if (request) child.send({ type: request }, error => { if (error) finish(error) })
    })
  }
  return {
    ready: exchange(['ati:ready']),
    commit: () => exchange(['ati:committed'], 'ati:commit'),
    handoff: () => exchange(['exit', 'ati:busy'], 'ati:handoff'),
    get closed() { return closed },
    async drainAfterCommitError() {
      if (child.connected) child.disconnect()
      // The receipt may already be visible to the OS. Let a serving desktop
      // save final writes through its disconnect handler instead of killing it.
      await exit
    },
    async discard() {
      // Only speculative instances, or instances that failed startup, reach here.
      if (!closed) child.kill('SIGKILL')
      await exit
    }
  }
}
