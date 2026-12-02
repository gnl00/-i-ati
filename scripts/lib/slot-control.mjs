/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone Node ESM script. */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export function openSlotControl(home) {
  const db = new DatabaseSync(join(home, 'control.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
  const id = db.prepare('PRAGMA application_id').get().application_id
  // ATIS identifies a private controller database before we touch its siblings.
  const appId = 0x41544953
  if (id !== appId) {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
    const previousControl = tables.some(row => row.name === 'desktop') &&
      db.prepare('PRAGMA table_info(desktop)').all().map(col => col.name).join(',') === 'id,active,trial,phase,detail,request'
    if (id || (tables.length && !previousControl)) {
      db.close()
      throw new Error('The chosen slot home contains a different database.')
    }
    db.exec(`PRAGMA application_id=${appId}`)
  }
  db.exec(`CREATE TABLE IF NOT EXISTS desktop (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      active TEXT CHECK (active IN ('A', 'B')),
      trial TEXT CHECK (trial IN ('A', 'B')),
      phase TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', request TEXT
    );
    CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- Every supervisor, including older versions, replaces 'source' on start.
    CREATE TRIGGER IF NOT EXISTS reset_preview_update_support AFTER INSERT ON settings
      WHEN NEW.name='source' BEGIN DELETE FROM settings WHERE name='previewUpdates'; END;
    INSERT OR IGNORE INTO desktop (id, phase) VALUES (1, 'stopped');`)
  const setting = key => db.prepare('SELECT value FROM settings WHERE name=?').get(key)?.value
  const set = (key, value) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key, value)
  return {
    source: () => setting('source'),
    setSource(value) {
      set('source', value)
      set('previewUpdates', '1')
    },
    trialTicket: () => setting('trialTicket'),
    read: () => ({ ...db.prepare('SELECT active, trial, phase, detail, request FROM desktop').get() }),
    phase: (phase, detail = '') => db.prepare('UPDATE desktop SET phase=?, detail=?').run(phase, detail),
    beginTrial(slot, ticket) {
      set('trialTicket', ticket)
      db.prepare('UPDATE desktop SET trial=?').run(slot)
    },
    commit: slot => db.prepare('UPDATE desktop SET active=?, trial=NULL').run(slot),
    clearTrial: () => db.exec('UPDATE desktop SET trial=NULL'),
    enqueue(command) {
      if (command === 'update-preview' && !setting('previewUpdates')) {
        throw new Error('Restart the slot supervisor with pnpm slots stop and pnpm slots start before using update --skip-test.')
      }
      const result = db.prepare("UPDATE desktop SET request=? WHERE phase='running' AND request IS NULL").run(command)
      if (!result.changes) throw new Error('Desktop is not idle. Check the current slots status.')
    },
    // Atomic dequeue also closes admission to a second concurrent request.
    take: () => db.prepare("UPDATE desktop SET phase=request, request=NULL, detail='' WHERE request IS NOT NULL RETURNING phase").get()?.phase,
    reset: () => db.exec("UPDATE desktop SET phase='starting', detail=''"),
    close: () => db.close()
  }
}

export function claimSupervisor(home) {
  const db = new DatabaseSync(join(home, 'supervisor.lock'))
  try {
    db.exec('BEGIN IMMEDIATE')
    return db
  } catch (error) {
    db.close()
    if (error.errcode === 5) return null
    throw error
  }
}

export function issueProfileTicket(lockFile, ticket) {
  const db = new DatabaseSync(lockFile)
  try {
    // A disconnected Electron may still be flushing its profile. Its OS lock
    // survives the parent and is released only when that process exits.
    db.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS lease (ticket TEXT NOT NULL); DELETE FROM lease;')
    db.prepare('INSERT INTO lease VALUES (?)').run(ticket)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
