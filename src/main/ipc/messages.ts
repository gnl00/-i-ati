import { ipcMain } from 'electron'
import { chatDb } from '@main/db/chat'
import { AppConfigStore } from '@main/hosts/chat/config/AppConfigStore'
import { createLogger } from '@main/logging/LogService'
import { compressionService } from '@main/orchestration/chat/maintenance/MessageCompressionService'
import {
  DB_CHAT_CONTEXT_USAGE_GET,
  DB_MESSAGE_SAVE,
  DB_MESSAGE_GET_ALL,
  DB_MESSAGE_GET_BY_ID,
  DB_MESSAGE_GET_BY_IDS,
  DB_MESSAGE_GET_BY_CHAT_ID,
  DB_MESSAGE_GET_BY_CHAT_UUID,
  DB_MESSAGE_UPDATE,
  DB_MESSAGE_PATCH_UI_STATE,
  DB_MESSAGE_DELETE
} from '@shared/constants'
import type { ChatContextUsage, ChatContextUsageRequest } from '@shared/chat/contextUsage'

const logger = createLogger('DatabaseIPC')
const appConfigStore = new AppConfigStore()

function resolveRequestedModel(config: IAppConfig, request: ChatContextUsageRequest): AccountModel | undefined {
  const accounts = config.accounts ?? []
  const findModel = (account: ProviderAccount): AccountModel | undefined =>
    account.models.find(item => item.id === request.modelId && item.enabled !== false)

  if (request.accountId) {
    const preferred = accounts.find(account => account.id === request.accountId)
    const model = preferred ? findModel(preferred) : undefined
    if (model) {
      return model
    }
  }

  for (const account of accounts) {
    const model = findModel(account)
    if (model) {
      return model
    }
  }
  return undefined
}

export function registerMessageHandlers(): void {
  ipcMain.handle(DB_MESSAGE_SAVE, async (_event, data) => {
    logger.info('message.save')
    return chatDb.saveMessage(data)
  })

  ipcMain.handle(DB_MESSAGE_GET_ALL, async (_event) => {
    logger.info('message.get_all')
    return chatDb.getAllMessages()
  })

  ipcMain.handle(DB_MESSAGE_GET_BY_ID, async (_event, id) => {
    logger.info('message.get_by_id', { id })
    return chatDb.getMessageById(id)
  })

  ipcMain.handle(DB_MESSAGE_GET_BY_IDS, async (_event, ids) => {
    logger.info('message.get_by_ids', { count: ids?.length ?? 0 })
    return chatDb.getMessageByIds(ids)
  })

  const handleMessageGetByChatId = async (_event: Electron.IpcMainInvokeEvent, chatId: number) => {
    logger.info('message.get_by_chat_id', { chatId })
    return chatDb.getMessagesByChatId(chatId)
  }

  const handleMessageGetByChatUuid = async (
    _event: Electron.IpcMainInvokeEvent,
    chatUuid: string
  ) => {
    logger.info('message.get_by_chat_uuid', { chatUuid })
    return chatDb.getMessagesByChatUuid(chatUuid)
  }

  ipcMain.handle(DB_MESSAGE_GET_BY_CHAT_ID, handleMessageGetByChatId)

  ipcMain.handle(DB_MESSAGE_GET_BY_CHAT_UUID, handleMessageGetByChatUuid)

  ipcMain.handle(DB_MESSAGE_UPDATE, async (_event, data) => {
    logger.info('message.update', { id: data.id })
    return chatDb.updateMessage(data)
  })

  ipcMain.handle(DB_MESSAGE_PATCH_UI_STATE, async (_event, data: {
    id: number
    uiState: MessageUiStatePatch
  }) => {
    logger.info('message.patch_ui_state', {
      id: data.id,
      typewriterCompleted: data.uiState?.typewriterCompleted
    })
    return chatDb.patchMessageUiState(data.id, data.uiState)
  })

  ipcMain.handle(DB_MESSAGE_DELETE, async (_event, id) => {
    logger.info('message.delete', { id })
    return chatDb.deleteMessage(id)
  })

  ipcMain.handle('db:compressed-summary:save', async (_event, data: CompressedSummaryEntity) => {
    logger.info('compressed_summary.save', { id: data.id })
    return chatDb.saveCompressedSummary(data)
  })

  ipcMain.handle('db:compressed-summary:get-by-chat-id', async (_event, chatId: number) => {
    logger.info('compressed_summary.get_by_chat_id', { chatId })
    return chatDb.getCompressedSummariesByChatId(chatId)
  })

  ipcMain.handle('db:compressed-summary:get-active-by-chat-id', async (_event, chatId: number) => {
    logger.info('compressed_summary.get_active_by_chat_id', { chatId })
    return chatDb.getActiveCompressedSummariesByChatId(chatId)
  })

  ipcMain.handle('db:compressed-summary:update-status', async (_event, id: number, status: string) => {
    logger.info('compressed_summary.update_status', { id, status })
    return chatDb.updateCompressedSummaryStatus(id, status as 'active' | 'superseded' | 'invalid')
  })

  ipcMain.handle('db:compressed-summary:delete', async (_event, id: number) => {
    logger.info('compressed_summary.delete', { id })
    return chatDb.deleteCompressedSummary(id)
  })

  ipcMain.handle(
    DB_CHAT_CONTEXT_USAGE_GET,
    async (_event, request: ChatContextUsageRequest): Promise<ChatContextUsage | null> => {
      const chatId = typeof request?.chatId === 'number' && request.chatId > 0
        ? Math.floor(request.chatId)
        : undefined
      const modelId = typeof request?.modelId === 'string' ? request.modelId.trim() : ''
      if (!chatId || !modelId) {
        logger.warn('chat_context_usage.invalid_request', { chatId, modelId })
        return null
      }

      const config = appConfigStore.getConfig()
      const resolvedModel = config ? resolveRequestedModel(config, { chatId, modelId, accountId: request.accountId }) : undefined
      const model: AccountModel = resolvedModel ?? { id: modelId, label: modelId, type: 'llm' }
      const usage = compressionService.measureContextUsage(chatId, model, undefined, config?.compression)

      logger.info('chat_context_usage.get', {
        chatId,
        modelId,
        accountId: request.accountId,
        usedTokenCount: usage.usedTokenCount,
        contextWindowTokens: usage.contextWindowTokens,
        triggerTokenRatio: usage.triggerTokenRatio,
        thresholdTokenCount: usage.thresholdTokenCount,
        modelResolved: Boolean(resolvedModel)
      })

      return usage
    }
  )
}
