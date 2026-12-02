import { app } from 'electron'
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute } from 'node:path'

interface LeaseDatabase {
  exec(sql: string): void
  prepare(sql: string): { get(): { ticket?: string } | undefined }
}

// Retain the write transaction until Electron exits (including shutdown hooks).
let profileLease: LeaseDatabase | undefined
let receipt: { path: string; ticket: string } | undefined

export const managedSlot = process.env.ATI_SLOT === 'A' || process.env.ATI_SLOT === 'B'

export function acquireDesktopProfile(): boolean {
  if (managedSlot) {
    const profile = app.commandLine.getSwitchValue('user-data-dir')
    if (!isAbsolute(profile) || !process.connected || !process.send) {
      throw new Error('A managed slot requires an absolute user-data-dir and supervisor IPC.')
    }
    if (process.env.ATI_SLOT_MODE !== 'probe') {
      const lock = process.env.ATI_SLOT_PROFILE_LOCK
      const ticket = process.env.ATI_SLOT_TICKET
      if (!lock || !isAbsolute(lock) || !ticket) throw new Error('Missing slot profile lease.')
      // Lazy loading keeps the ordinary Electron launch independent of node:sqlite.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => LeaseDatabase }
      if (process.env.ATI_SLOT_RECEIPT) {
        if (!isAbsolute(process.env.ATI_SLOT_RECEIPT)) throw new Error('Invalid slot activation receipt.')
        receipt = { path: process.env.ATI_SLOT_RECEIPT, ticket }
      }
      delete process.env.ATI_SLOT_RECEIPT
      delete process.env.ATI_SLOT_TICKET
      delete process.env.ATI_SLOT_PROFILE_LOCK
      profileLease = new DatabaseSync(lock)
      profileLease.exec('BEGIN IMMEDIATE')
      if (profileLease.prepare('SELECT ticket FROM lease').get()?.ticket !== ticket) {
        throw new Error('The supervisor replaced this slot profile lease.')
      }
    }
    mkdirSync(profile, { recursive: true, mode: 0o700 })
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
  }
  return app.requestSingleInstanceLock()
}

// Until this durable marker exists the supervisor can restore the pre-switch
// profile. All user input and external services stay gated until publication.
export function publishSlotReceipt(): void {
  if (!receipt) return
  const temp = receipt.path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, receipt.ticket, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, receipt.path)
    if (process.platform !== 'win32') {
      const dir = openSync(dirname(receipt.path), 'r')
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
    receipt = undefined
  } finally {
    rmSync(temp, { force: true })
  }
}

export function reportSlot(type: string, reason?: string): void {
  if (process.connected) process.send?.({ type, ...(reason && { reason }) })
}

export function failDesktopStartup(error: unknown): void {
  console.error('[App] Startup failed:', error)
  reportSlot('ati:error', error instanceof Error ? error.message : String(error))
  app.exit(1)
}
