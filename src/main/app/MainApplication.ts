import { electronApp, optimizer } from '@electron-toolkit/utils'
import { mcpRuntimeService } from '@main/services/mcpRuntime'
import { BrowserWindow, app, globalShortcut, ipcMain, powerMonitor } from 'electron'
import { destroyWindowPool, getWindowPool } from '@main/tools/webTools/BrowserWindowPool'
import { cleanupDevServers, hasLiveDevServers } from '@main/tools/devServer/DevServerProcessor'
import { initializeMainEmbeddedTools } from '@main/tools'
import { mainIPCSetup } from '@main/main-ipc'
import {
  createWindow,
  getMainWindow,
  showMainWindow,
  setMainWindowAppQuitting
} from '@main/main-window'
import { databaseRuntime } from '@main/db/runtime'
import { configDb } from '@main/db/config'
import MemoryService from '@main/services/memory/MemoryService'
import { SkillService } from '@main/services/skills/SkillService'
import { schedulerService } from '@main/services/scheduler/SchedulerService'
import { smartMessageGenerationService, smartMessageSchedulerService } from '@main/services/smartMessages'
import { telegramGatewayService } from '@main/services/telegram'
import { modelsDevCacheService } from '@main/services/models/ModelsDevCacheService'
import { imageAssetService } from '@main/services/images/ImageAssetService'
import { emotionAssetService } from '@main/services/emotion/EmotionAssetService'
import subagentRunService from '@main/services/subagent/subagent-run-service'
import { hasPendingCommandProcessCleanup, waitForCommandProcessCleanup } from '@main/services/command/CommandProcessRunner'
import { knowledgebaseService } from '@main/services/knowledgebase/KnowledgebaseService'
import { installMainConsoleCapture } from '@main/logging/console-capture'
import { createPerfLogger, logService } from '@main/logging/LogService'
import { StartupTracer } from '@main/utils/startupTracer'
import { SLOT_HANDOFF_VERSION } from '@shared/constants/slotHandoff'
import { STARTUP_RENDERER_MARK, STARTUP_RENDERER_READY } from '@shared/constants/startup'
import { failDesktopStartup, managedSlot } from './desktopProfile'
import { SlotLifecycle } from './SlotLifecycle'
import { isAppFrame } from './rendererHandoff'
import { RunService } from '@main/orchestration/chat/run'
import appIcon from '../../../build/icon.png?asset'

export class MainApplication {
  private readonly startupTracer = new StartupTracer()
  private readonly startupLogger = createPerfLogger('Startup')
  private rendererReadyMarked = false
  private rendererSummaryScheduled = false
  private cleanupDone = false
  private lifecycleRegistered = false
  private waitingForSubagents = false
  private slot?: SlotLifecycle
  private readonly handleResume = (): void => schedulerService.wake()

  registerLifecycle(): void {
    if (this.lifecycleRegistered) return
    this.lifecycleRegistered = true
    this.startupTracer.mark('boot.start')
    if (managedSlot) {
      const runs = new RunService()
      this.slot = new SlotLifecycle(() => {
        this.startSchedulers()
        this.startBackgroundServices()
      }, () => {
        if (runs.hasPendingWork || subagentRunService.hasPending() || hasPendingCommandProcessCleanup()) {
          return 'Agent work is still running.'
        }
        if (schedulerService.hasPendingWork || smartMessageGenerationService.hasPendingWork ||
            knowledgebaseService.hasPendingWork || telegramGatewayService.hasPendingWork) {
          return 'Background work is still running.'
        }
        if (hasLiveDevServers()) return 'Stop the running preview server before switching slots.'
        return undefined
      })
      // A disconnect during the service import can predate SlotLifecycle's
      // listener. The second check closes that gap before opening the profile.
      if (!process.connected) {
        app.quit()
        return
      }
    }
    this.registerStartupTracing()
    app.on('second-instance', () => {
      if (app.isReady() && (!this.slot || this.slot.active)) showMainWindow()
    })

    void app.whenReady()
      .then(() => this.start())
      .catch((error) => {
        if (this.slot) failDesktopStartup(error)
        else console.error('[App] Failed during app.whenReady bootstrap:', error)
      })

    app.on('before-quit', (event) => {
      if (this.slot?.capturing) {
        event.preventDefault()
        return
      }
      setMainWindowAppQuitting(true)
      if (subagentRunService.hasPending() || hasPendingCommandProcessCleanup()) {
        event.preventDefault()
        if (!this.waitingForSubagents) {
          this.waitingForSubagents = true
          void subagentRunService.shutdown()
            .then(() => waitForCommandProcessCleanup())
            .catch(error => console.error('[App] Subagent shutdown failed:', error))
            .finally(() => app.quit())
        }
        return
      }
      this.stop()
    })

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        app.quit()
      }
    })
  }

  private async start(): Promise<void> {
    await logService.initialize()
    installMainConsoleCapture()
    this.startupTracer.mark('app.ready')
    if (process.platform === 'darwin' && app.dock) {
      app.dock.setIcon(appIcon)
    }

    console.log('[App] Initializing database service...')
    this.startupTracer.mark('db.init.start')
    await databaseRuntime.initialize()
    await subagentRunService.initialize()
    this.startupTracer.mark('db.init.end')
    const appConfig = configDb.initConfig()

    console.log('[App] Initializing memory service...')
    this.startupTracer.mark('memory.init.start')
    try {
      await MemoryService.initialize()
    } catch (error) {
      if (this.slot) throw error
      console.error('[App] Failed to initialize memory service; continuing without vector memory features:', error)
    }
    this.startupTracer.mark('memory.init.end')

    console.log('[App] Initializing knowledgebase service...')
    this.startupTracer.mark('knowledgebase.init.start')
    try {
      await knowledgebaseService.initialize()
    } catch (error) {
      if (this.slot) throw error
      console.error('[App] Failed to initialize knowledgebase service; continuing without knowledgebase features:', error)
    }
    this.startupTracer.mark('knowledgebase.init.end')

    await SkillService.initializeFromConfig(appConfig)
    electronApp.setAppUserModelId('com.electron')
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    this.startupTracer.mark('ipc.init.start')
    initializeMainEmbeddedTools()
    mainIPCSetup()
    await emotionAssetService.registerProtocol()
    imageAssetService.registerProtocol()
    this.startupTracer.mark('ipc.init.end')

    if (!this.slot) this.startSchedulers()

    console.log('[App] Initializing main window...')
    this.startupTracer.mark('window.create.start')
    createWindow((window) => {
      this.slot?.prepareWindow(window)
      window.webContents.once('did-finish-load', () => {
        this.startupTracer.mark('window.did-finish-load')
      })
    }, !this.slot)
    this.startupTracer.mark('window.create.end')
    if (!this.slot) this.startBackgroundServices()
    app.on('activate', () => {
      if (!this.slot || this.slot.active) this.activateMainWindow()
    })
  }

  private startSchedulers(): void {
    schedulerService.start()
    powerMonitor.on('resume', this.handleResume)
    smartMessageSchedulerService.start()
    void modelsDevCacheService.ensureFreshSnapshot().catch((error) => {
      console.error('[App#TASK] Failed to initialize models.dev cache:', error)
    })
  }

  private startBackgroundServices(): void {
    console.log('[App#TASK] Initializing window pool...')
    void getWindowPool().initialize()
      .then(() => console.log('[App#TASK] Window pool initialized'))
      .catch((error) => console.error('[App#TASK] Failed to initialize window pool:', error))

    void telegramGatewayService.start().catch((error) => {
      console.error('[App#TASK] Failed to start telegram gateway:', error)
    })
  }

  private stop(): void {
    if (this.cleanupDone) return
    this.cleanupDone = true
    powerMonitor.removeListener('resume', this.handleResume)
    globalShortcut.unregisterAll()
    mcpRuntimeService.disconnectAll()
    destroyWindowPool()
    cleanupDevServers()
    schedulerService.stop()
    smartMessageSchedulerService.stop()
    telegramGatewayService.stop()
  }

  private activateMainWindow(): void {
    const existingWindow = getMainWindow()
    if (existingWindow) {
      if (existingWindow.isMinimized()) {
        existingWindow.restore()
      }
      return
    }

    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  }

  private registerStartupTracing(): void {
    ipcMain.on(STARTUP_RENDERER_READY, (event, handoffVersion?: number) => {
      if (this.slot) {
        const window = getMainWindow()
        if (handoffVersion !== SLOT_HANDOFF_VERSION || !window || event.sender !== window.webContents ||
            !isAppFrame(window, event.senderFrame)) return
        this.slot.ready()
      }
      if (this.rendererReadyMarked) return
      this.rendererReadyMarked = true
      this.startupTracer.mark('renderer.ready')
      if (this.rendererSummaryScheduled) return
      this.rendererSummaryScheduled = true
      setTimeout(() => this.startupTracer.reportWithLabel('after-renderer-ready'), 200)
    })

    ipcMain.on(STARTUP_RENDERER_MARK, (_event, label: string, offsetMs?: number) => {
      const safeLabel = typeof label === 'string' ? label : 'renderer.mark'
      if (typeof offsetMs === 'number' && Number.isFinite(offsetMs)) {
        this.startupLogger.info('renderer.mark', {
          label: `renderer.${safeLabel}`,
          offsetMs: Number(offsetMs.toFixed(1))
        })
        return
      }
      this.startupTracer.mark(`renderer.${safeLabel}`)
    })
  }
}
