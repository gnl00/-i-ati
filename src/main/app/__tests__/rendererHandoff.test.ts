import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { SLOT_CAPTURED, SLOT_RESTORE } from '@shared/constants/slotHandoff'
import { captureRendererHandoff, registerRendererHandoff } from '../rendererHandoff'

// Inference retains the concrete IPC mock argument types used by the tests.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup() {
  const frame = { url: pathToFileURL(join(__dirname, '../../renderer/index.html')).href }
  const ipc = Object.assign(new EventEmitter(), { handle: vi.fn(), removeHandler: vi.fn() })
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame, ipc, send: vi.fn() })
  const window = { webContents: contents } as unknown as BrowserWindow
  return { frame, ipc, contents, window }
}

describe('renderer handoff IPC', () => {
  it('serves the current snapshot only to the packaged main frame', () => {
    const { window, frame, ipc } = setup()
    let snapshot: { draft: string } | null = { draft: 'private' }
    const remove = registerRendererHandoff(window, () => snapshot)
    const [, restore] = ipc.handle.mock.calls[0]
    expect(() => restore({ senderFrame: { ...frame } })).toThrow('Unexpected')
    expect(restore({ senderFrame: frame })).toEqual({ draft: 'private' })
    expect(restore({ senderFrame: frame })).toEqual({ draft: 'private' })
    snapshot = null
    expect(restore({ senderFrame: frame })).toBeNull()
    remove()
    expect(ipc.removeHandler).toHaveBeenCalledWith(SLOT_RESTORE)
  })

  it('ignores stale replies and subframes, propagates a busy response and removes listeners', async () => {
    const { window, frame, contents, ipc } = setup()
    const captured = captureRendererHandoff(window)
    const [, id] = contents.send.mock.calls[0]
    ipc.emit(SLOT_CAPTURED, { senderFrame: frame }, 'wrong', { ok: true, snapshot: {} })
    ipc.emit(SLOT_CAPTURED, { senderFrame: { ...frame } }, id, { ok: true, snapshot: {} })
    ipc.emit(SLOT_CAPTURED, { senderFrame: frame }, id, { ok: false, error: 'Editing' })
    await expect(captured).rejects.toThrow('Editing')
    expect(ipc.listenerCount(SLOT_CAPTURED)).toBe(0)
    expect(contents.listenerCount('destroyed')).toBe(0)
  })
})
