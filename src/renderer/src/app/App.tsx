import Home from '@renderer/app/shell/Home'
import { ThemeProvider } from '@renderer/shared/providers/ThemeProvider'
import { useEffect } from 'react'
import { SLOT_COMMITTED, SLOT_HANDOFF_VERSION } from '@shared/constants/slotHandoff'
import { STARTUP_RENDERER_READY } from '@shared/constants/startup'
import { rendererStartupTracer } from '@renderer/shared/lib/startupTracer'
import { hydrateDeferredAppConfig } from '@renderer/infrastructure/config/appConfig'

import type { JSX } from "react";

function App(): JSX.Element {
  useEffect(() => {
    const unsubscribe = window.electron?.managedSlot
      ? window.electron.ipcRenderer.once(SLOT_COMMITTED, () => { void hydrateDeferredAppConfig() })
      : undefined
    window.electron?.ipcRenderer?.send(STARTUP_RENDERER_READY, window.electron.managedSlot ? SLOT_HANDOFF_VERSION : undefined)
    rendererStartupTracer.mark('app.mounted')
    if (!window.electron?.managedSlot) void hydrateDeferredAppConfig()
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        rendererStartupTracer.mark('first.paint')
      })
    })
    return unsubscribe
  }, [])

  return (
    <ThemeProvider>
      <Home />
    </ThemeProvider>
  )
}

export default App
