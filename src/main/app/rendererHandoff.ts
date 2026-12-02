import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow, IpcMainEvent, WebFrameMain } from 'electron'
import { SLOT_CAPTURE, SLOT_CAPTURED, SLOT_RESTORE } from '@shared/constants/slotHandoff'

export function isAppFrame(window: BrowserWindow, frame: WebFrameMain | null): boolean {
  return Boolean(frame && frame === window.webContents.mainFrame &&
    frame.url === pathToFileURL(join(__dirname, '../renderer/index.html')).href)
}

export function registerRendererHandoff(window: BrowserWindow, getSnapshot: () => unknown): () => void {
  const ipc = window.webContents.ipc
  ipc.handle(SLOT_RESTORE, event => {
    if (!isAppFrame(window, event.senderFrame)) throw new Error('Unexpected slot renderer')
    return getSnapshot()
  })
  return () => ipc.removeHandler(SLOT_RESTORE)
}

export function captureRendererHandoff(window: BrowserWindow): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const contents = window.webContents
    if (!isAppFrame(window, contents.mainFrame)) throw new Error('Unexpected slot renderer')
    const id = randomUUID()
    const ipc = contents.ipc
    const cleanup = (): void => {
      clearTimeout(timeout)
      ipc.removeListener(SLOT_CAPTURED, onReply)
      contents.removeListener('destroyed', onDestroyed)
    }
    const fail = (error: Error): void => { cleanup(); reject(error) }
    const onDestroyed = (): void => fail(new Error('Slot window closed during handoff'))
    const onReply = (event: IpcMainEvent, request: unknown, response: {
      ok?: boolean; snapshot?: unknown; error?: string
    } | null): void => {
      if (request !== id || !isAppFrame(window, event.senderFrame)) return
      if (response?.ok !== true || !response.snapshot) {
        fail(new Error(response?.error || 'Could not capture slot state'))
        return
      }
      cleanup()
      resolve(response.snapshot)
    }
    const timeout = setTimeout(() => fail(new Error('Slot renderer did not respond')), 10_000)
    contents.once('destroyed', onDestroyed)
    ipc.on(SLOT_CAPTURED, onReply)
    try {
      contents.send(SLOT_CAPTURE, id)
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
