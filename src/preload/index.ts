import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'

const resolveOsType = (): string => {
  switch (process.platform) {
    case 'darwin':
      return 'Darwin'
    case 'win32':
      return 'Windows_NT'
    case 'linux':
      return 'Linux'
    default:
      return 'unknown'
  }
}

// System information available to renderer
const systemInfo = {
  platform: process.platform,
  arch: process.arch,
  osType: resolveOsType()
}

const managedSlot = process.env.ATI_SLOT === 'A' || process.env.ATI_SLOT === 'B'
let pendingInvokes = 0

const electronBridge = {
  managedSlot,
  hasPendingInvokes: (): boolean => pendingInvokes > 0,
  ipcRenderer: {
    send(channel: string, ...args: unknown[]) {
      ipcRenderer.send(channel, ...args)
    },
    invoke(channel: string, ...args: unknown[]) {
      if (!managedSlot) return ipcRenderer.invoke(channel, ...args)
      pendingInvokes += 1
      return ipcRenderer.invoke(channel, ...args).finally(() => { pendingInvokes -= 1 })
    },
    on(channel: string, listener: (...args: unknown[]) => void) {
      ipcRenderer.on(channel, listener as Parameters<typeof ipcRenderer.on>[1])
      return () => {
        ipcRenderer.removeListener(channel, listener as Parameters<typeof ipcRenderer.on>[1])
      }
    },
    once(channel: string, listener: (...args: unknown[]) => void) {
      ipcRenderer.once(channel, listener as Parameters<typeof ipcRenderer.once>[1])
      return () => {
        ipcRenderer.removeListener(channel, listener as Parameters<typeof ipcRenderer.once>[1])
      }
    },
    removeListener(channel: string, listener: (...args: unknown[]) => void) {
      ipcRenderer.removeListener(channel, listener as Parameters<typeof ipcRenderer.on>[1])
      return this
    },
    removeAllListeners(channel: string) {
      ipcRenderer.removeAllListeners(channel)
    }
  },
  webFrame: {
    insertCSS(css: string) {
      return webFrame.insertCSS(css)
    },
    setZoomFactor(factor: number) {
      if (typeof factor === 'number' && factor > 0) {
        webFrame.setZoomFactor(factor)
      }
    },
    setZoomLevel(level: number) {
      if (typeof level === 'number') {
        webFrame.setZoomLevel(level)
      }
    }
  },
  webUtils: {
    getPathForFile(file: File) {
      return webUtils.getPathForFile(file)
    }
  },
  process: {
    get platform() {
      return process.platform
    },
    get versions() {
      return process.versions
    },
    get env() {
      const env = { ...process.env }
      delete env.ATI_SLOT_RECEIPT
      delete env.ATI_SLOT_TICKET
      delete env.ATI_SLOT_PROFILE_LOCK
      return env
    }
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronBridge)
    contextBridge.exposeInMainWorld('systemInfo', () => systemInfo)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronBridge
  // @ts-ignore (define in dts)
  window.systemInfo = () => systemInfo
}
