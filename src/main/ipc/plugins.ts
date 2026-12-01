import { ipcMain } from 'electron'
import { pluginDb } from '@main/db/plugins'
import { createLogger } from '@main/logging/LogService'
import { DB_PLUGINS_GET, DB_PLUGINS_IMPORT, DB_PLUGINS_REMOTE_INSTALL, DB_PLUGINS_REMOTE_LIST, DB_PLUGINS_RESCAN, DB_PLUGINS_SAVE, DB_PLUGINS_UNINSTALL } from '@shared/constants'

const logger = createLogger('DatabaseIPC')

export function registerPluginHandlers(): void {
  ipcMain.handle(DB_PLUGINS_GET, async () => {
    logger.info('plugins.get')
    return pluginDb.getPlugins()
  })

  ipcMain.handle(DB_PLUGINS_REMOTE_LIST, async () => {
    logger.info('plugins.remote_list')
    try {
      return await pluginDb.listRemotePlugins()
    } catch (error) {
      logger.warn('plugins.remote_list_failed', {
        error: error instanceof Error ? error.message : String(error)
      })
      return []
    }
  })

  ipcMain.handle(DB_PLUGINS_REMOTE_INSTALL, async (_event, pluginId: string) => {
    logger.info('plugins.remote_install', { pluginId })
    return pluginDb.installRemotePlugin(pluginId)
  })

  ipcMain.handle(DB_PLUGINS_SAVE, async (_event, configs: AppPluginConfig[]) => {
    logger.info('plugins.save_configs', { count: configs.length })
    return pluginDb.savePluginConfigs(configs)
  })

  ipcMain.handle(DB_PLUGINS_RESCAN, async () => {
    logger.info('plugins.rescan_local')
    return pluginDb.rescanLocalPlugins()
  })

  ipcMain.handle(DB_PLUGINS_IMPORT, async (_event, sourceDir: string) => {
    logger.info('plugins.import_local', { sourceDir })
    return pluginDb.importLocalPluginFromDirectory(sourceDir)
  })

  ipcMain.handle(DB_PLUGINS_UNINSTALL, async (_event, pluginId: string) => {
    logger.info('plugins.uninstall_local', { pluginId })
    return pluginDb.uninstallLocalPlugin(pluginId)
  })
}
