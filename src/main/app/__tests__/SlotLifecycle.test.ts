import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, Rectangle } from 'electron'

const m = vi.hoisted(() => ({
  profile: '', quit: vi.fn(), report: vi.fn(), capture: vi.fn(), restore: vi.fn(),
  receipt: vi.fn(), services: vi.fn(), busy: vi.fn<() => string | undefined>(),
  window: {
    once: vi.fn(), show: vi.fn(), showInactive: vi.fn(), focus: vi.fn(), setEnabled: vi.fn(), setBounds: vi.fn(),
    isFocused: (): boolean => true, isMinimized: (): boolean => false,
    isDestroyed: (): boolean => false, isVisible: (): boolean => true, isMaximized: (): boolean => false,
    isFullScreen: (): boolean => false, getNormalBounds: (): Rectangle => ({ x: 4, y: 7, width: 840, height: 920 }),
    webContents: { send: vi.fn(), on: vi.fn(), mainFrame: { url: 'file:///renderer/index.html' },
      isDestroyed: (): boolean => false, isCrashed: vi.fn(() => false), session: { flushStorageData: vi.fn(), cookies: { flushStore: vi.fn() } } }
  }
}))
vi.mock('electron', () => ({ app: { getPath: (): string => m.profile, quit: m.quit, exit: vi.fn() } }))
vi.mock('@main/main-window', () => ({ getMainWindow: (): typeof m.window => m.window }))
vi.mock('../desktopProfile', () => ({ reportSlot: m.report, publishSlotReceipt: m.receipt }))
vi.mock('../rendererHandoff', () => ({ captureRendererHandoff: m.capture, registerRendererHandoff: m.restore, isAppFrame: (_window: unknown, frame: unknown): boolean => frame === m.window.webContents.mainFrame }))

import { SlotLifecycle } from '../SlotLifecycle'

const nativeWindow = m.window as unknown as BrowserWindow
function prepare(slot: SlotLifecycle): () => unknown {
  slot.prepareWindow(nativeWindow)
  const getSnapshot = m.restore.mock.lastCall![1] as () => unknown
  getSnapshot()
  return getSnapshot
}
const message = (type: string): void => { process.emit('message', { type }, undefined) }
let initialMessages: readonly unknown[]
let initialDisconnect: readonly unknown[]
beforeEach(() => {
  initialMessages = process.listeners('message')
  initialDisconnect = process.listeners('disconnect')
  m.profile = mkdtempSync(join(tmpdir(), 'ati-slot-lifecycle-'))
  vi.resetAllMocks()
  m.capture.mockResolvedValue({ chat: 'chat-23', draft: 'first draft' })
})
afterEach(() => {
  for (const fn of process.listeners('message')) if (!initialMessages.includes(fn)) process.off('message', fn)
  for (const fn of process.listeners('disconnect')) if (!initialDisconnect.includes(fn)) process.off('disconnect', fn)
  rmSync(m.profile, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('managed desktop slot', () => {
  it('defers window and background work to commit and saves/restores a single handoff', async () => {
    const a = new SlotLifecycle(m.services, m.busy)
    prepare(a)
    message('ati:commit')
    a.ready()
    expect(m.services).not.toHaveBeenCalled()
    expect(m.window.show).not.toHaveBeenCalled()
    expect(m.report).toHaveBeenCalledWith('ati:ready')
    message('ati:commit')
    message('ati:commit')
    expect(m.services).toHaveBeenCalledOnce()
    message('ati:handoff')
    await vi.waitFor(() => expect(m.quit).toHaveBeenCalledOnce())
    const path = join(m.profile, '.ati-slot-handoff.json')
    expect(JSON.parse(readFileSync(path, 'utf8')).renderer.draft).toBe('first draft')

    const b = new SlotLifecycle(m.services, m.busy)
    const getSnapshot = prepare(b)
    expect(getSnapshot()).toEqual({ chat: 'chat-23', draft: 'first draft' })
    expect(m.window.setBounds).toHaveBeenCalledWith(m.window.getNormalBounds())
    expect(existsSync(path)).toBe(true)
    b.ready()
    message('ati:commit')
    expect(existsSync(path)).toBe(false)
    expect(getSnapshot()).toBeNull()
  })

  it('preserves the active desktop when busy before or during capture', async () => {
    const a = new SlotLifecycle(m.services, m.busy)
    prepare(a)
    a.ready()
    message('ati:commit')
    m.busy.mockReturnValueOnce('Agent work is still running.')
    message('ati:handoff')
    expect(m.capture).not.toHaveBeenCalled()
    expect(m.report).toHaveBeenCalledWith('ati:busy', 'Agent work is still running.')
    m.busy.mockReturnValueOnce(undefined).mockReturnValueOnce('Background work is still running.')
    message('ati:handoff')
    await vi.waitFor(() => expect(m.window.setEnabled).toHaveBeenLastCalledWith(true))
    expect(a.active).toBe(true)
    expect(m.quit).not.toHaveBeenCalled()
    expect(existsSync(join(m.profile, '.ati-slot-handoff.json'))).toBe(false)
  })

  it.each(['did-start-navigation', 'render-process-gone'])('rejects %s between restore and commit', event => {
    const slot = new SlotLifecycle(m.services, m.busy)
    slot.prepareWindow(nativeWindow)
    const navigate = m.window.webContents.on.mock.calls.find(([name]) => name === 'did-start-navigation')![1]
    navigate({ isMainFrame: true, isSameDocument: false }) // initial load
    m.restore.mock.lastCall![1]()
    slot.ready()
    expect(m.report).toHaveBeenCalledWith('ati:ready')
    const listener = m.window.webContents.on.mock.calls.find(([name]) => name === event)![1]
    listener({ isMainFrame: true, isSameDocument: false })
    message('ati:commit')
    expect(m.report).toHaveBeenCalledWith('ati:error', expect.any(String))
    expect(m.receipt).not.toHaveBeenCalled()
    expect(m.services).not.toHaveBeenCalled()
  })

  it('checks native renderer health before publishing the receipt', () => {
    const slot = new SlotLifecycle(m.services, m.busy)
    prepare(slot)
    slot.ready()
    m.window.webContents.isCrashed.mockReturnValueOnce(true)
    message('ati:commit')
    expect(m.report).toHaveBeenCalledWith('ati:error', 'The restored slot document is unavailable.')
    expect(m.receipt).not.toHaveBeenCalled()
  })

  it('keeps services and user input gated when receipt publication fails', () => {
    const slot = new SlotLifecycle(m.services, m.busy)
    prepare(slot)
    slot.ready()
    m.receipt.mockImplementationOnce(() => { throw new Error('Receipt unavailable') })
    message('ati:commit')
    expect(m.window.showInactive).toHaveBeenCalledOnce()
    expect(m.window.setEnabled).toHaveBeenLastCalledWith(false)
    expect(m.services).not.toHaveBeenCalled()
    expect(m.report).toHaveBeenCalledWith('ati:error', 'Error: Receipt unavailable')
    expect(slot.active).toBe(false)
  })

  it('keeps the committed window active if a background service fails', () => {
    const slot = new SlotLifecycle(m.services, m.busy)
    prepare(slot)
    slot.ready()
    m.services.mockImplementationOnce(() => { throw new Error('Scheduler unavailable') })
    message('ati:commit')
    expect(m.receipt).toHaveBeenCalledOnce()
    expect(slot.active).toBe(true)
    expect(m.window.setEnabled).toHaveBeenLastCalledWith(true)
    expect(m.report).toHaveBeenCalledWith('ati:committed')
  })

  it('closes a probe without starting services or creating a snapshot', () => {
    vi.stubEnv('ATI_SLOT_MODE', 'probe')
    const probe = new SlotLifecycle(m.services, m.busy)
    prepare(probe)
    probe.ready()
    message('ati:commit')
    message('ati:handoff')
    expect(m.quit).toHaveBeenCalledOnce()
    expect(m.services).not.toHaveBeenCalled()
    expect(m.capture).not.toHaveBeenCalled()
    expect(m.window.show).not.toHaveBeenCalled()
  })
})
