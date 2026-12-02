import { app, type BrowserWindow, type Rectangle, type WebFrameMain } from 'electron'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMainWindow } from '@main/main-window'
import { SLOT_COMMITTED } from '@shared/constants/slotHandoff'
import { publishSlotReceipt, reportSlot } from './desktopProfile'
import { captureRendererHandoff, isAppFrame, registerRendererHandoff } from './rendererHandoff'

type Handoff = {
  version: 1
  bounds: Rectangle
  maximized: boolean
  fullscreen: boolean
  visible: boolean
  focused?: boolean
  minimized?: boolean
  renderer: unknown
}

export class SlotLifecycle {
  private readonly path = join(app.getPath('userData'), '.ati-slot-handoff.json')
  private readonly probe = process.env.ATI_SLOT_MODE === 'probe'
  private phase: 'starting' | 'ready' | 'active' | 'capturing' | 'quitting' = 'starting'
  private snapshot: Handoff | null = null
  private restoredFrame?: WebFrameMain

  constructor(
    private readonly startServices: () => void,
    private readonly busyReason: () => string | undefined
  ) {
    process.on('message', message => {
      if (typeof message !== 'object' || !message || !('type' in message)) return
      if (message.type === 'ati:commit') this.commit()
      if (message.type === 'ati:handoff') void this.handoff()
    })
    process.once('disconnect', () => {
      // The supervisor may have crashed. Its replacement fences this process's
      // lease before touching the profile. Allow in-flight work to finish first.
      const drain = (): void => {
        if (this.phase === 'quitting') return
        if (this.phase !== 'active' && this.phase !== 'capturing') {
          app.quit()
          return
        }
        void this.handoff().then(() => {
          if (this.phase !== 'quitting') setTimeout(drain, 1000)
        })
      }
      drain()
    })
  }

  get active(): boolean {
    return this.phase === 'active'
  }

  get capturing(): boolean {
    return this.phase === 'capturing'
  }

  prepareWindow(window: BrowserWindow): void {
    if (!this.probe && existsSync(this.path)) {
      const saved: Handoff = JSON.parse(readFileSync(this.path, 'utf8'))
      if (saved?.version !== 1 || !saved.bounds || !('renderer' in saved)) {
        throw new Error('Unsupported desktop handoff snapshot.')
      }
      this.snapshot = saved
      window.setBounds(saved.bounds)
    }
    const contents = window.webContents
    const unregister = registerRendererHandoff(window, () => {
      if (this.phase !== 'starting' && this.phase !== 'ready') return null
      this.restoredFrame = contents.mainFrame
      return this.snapshot?.renderer ?? null
    })
    let initialNavigation = true
    contents.on('did-start-navigation', event => {
      if (!event.isMainFrame || event.isSameDocument) return
      if (!initialNavigation || this.restoredFrame) {
        this.rejectUncommitted('The slot renderer navigated again before activation.')
      }
      initialNavigation = false
    })
    contents.on('render-process-gone', () => this.rejectUncommitted('The slot renderer exited before activation.'))
    window.once('closed', () => {
      unregister()
      this.rejectUncommitted('The slot window closed before activation.')
    })
  }

  private rejectUncommitted(reason: string): void {
    if (this.phase !== 'starting' && this.phase !== 'ready') return
    this.phase = 'quitting'
    reportSlot('ati:error', reason)
    app.exit(1)
  }

  ready(): void {
    if (this.active) getMainWindow()?.webContents.send(SLOT_COMMITTED)
    if (this.phase !== 'starting') return
    if (!this.restoredFrame || this.restoredFrame !== getMainWindow()?.webContents.mainFrame) {
      this.rejectUncommitted('The active document did not restore the slot state.')
      return
    }
    this.phase = 'ready'
    reportSlot('ati:ready')
  }

  private commit(): void {
    if (this.probe || this.phase !== 'ready') return
    const window = getMainWindow()
    try {
      if (!window || window.webContents.isDestroyed() || window.webContents.isCrashed() ||
          !isAppFrame(window, this.restoredFrame ?? null)) {
        this.rejectUncommitted('The restored slot document is unavailable.')
        return
      }
      window.setEnabled(false)
      if (this.snapshot?.maximized) window.maximize()
      if (this.snapshot?.fullscreen) window.setFullScreen(true)
      if (this.snapshot?.visible !== false) window.showInactive()
      if (this.snapshot?.minimized) window.minimize()
      publishSlotReceipt()
      // If the snapshot cannot be consumed, a later launch could replay an
      // obsolete draft over newer user input. Keep input disabled on failure.
      rmSync(this.path, { force: true })
      this.phase = 'active'
      window.setEnabled(true)
      if (this.snapshot?.visible !== false && !this.snapshot?.minimized && this.snapshot?.focused !== false) {
        window.show()
        window.focus()
      }
      window.webContents.send(SLOT_COMMITTED)
      try { this.startServices() } catch (error) {
        console.error('[App] Background startup failed after slot activation:', error)
      }
      this.snapshot = null
      this.restoredFrame = undefined
      reportSlot('ati:committed')
    } catch (error) {
      reportSlot('ati:error', String(error))
      app.exit(1)
    }
  }

  private async handoff(): Promise<void> {
    if (this.phase === 'ready' && this.probe) {
      this.phase = 'quitting'
      reportSlot('ati:released')
      app.quit()
      return
    }
    if (this.phase !== 'active') return
    const window = getMainWindow()
    const reason = this.busyReason()
    if (reason || !window) {
      reportSlot('ati:busy', reason || 'The main window is unavailable.')
      return
    }
    this.phase = 'capturing'
    const focused = window.isFocused()
    const minimized = window.isMinimized()
    window.setEnabled(false)
    try {
      await window.webContents.session.cookies.flushStore()
      const renderer = await captureRendererHandoff(window)
      window.webContents.session.flushStorageData()
      // Recheck after all awaits. Capture publication and app.quit run in the
      // same Main event-loop turn so a new run cannot slip through the fence.
      const busy = this.busyReason()
      if (busy) throw new Error(busy)
      const snapshot: Handoff = {
        version: 1,
        renderer,
        bounds: window.getNormalBounds(),
        maximized: window.isMaximized(),
        fullscreen: window.isFullScreen(),
        visible: window.isVisible(),
        focused,
        minimized
      }
      writeFileSync(this.path + '.tmp', JSON.stringify(snapshot), { mode: 0o600, flush: true })
      renameSync(this.path + '.tmp', this.path)
      this.phase = 'quitting'
      reportSlot('ati:released')
      app.quit()
    } catch (error) {
      this.phase = 'active'
      if (!window.isDestroyed()) window.setEnabled(true)
      reportSlot('ati:busy', error instanceof Error ? error.message : String(error))
    }
  }
}
