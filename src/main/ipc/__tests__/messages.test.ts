import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DB_CHAT_CONTEXT_USAGE_GET,
  DB_MESSAGE_DELETE,
  DB_MESSAGE_GET_ALL,
  DB_MESSAGE_GET_BY_ID,
  DB_MESSAGE_GET_BY_IDS,
  DB_MESSAGE_GET_BY_CHAT_ID,
  DB_MESSAGE_GET_BY_CHAT_UUID,
  DB_MESSAGE_PATCH_UI_STATE,
  DB_MESSAGE_SAVE,
  DB_MESSAGE_UPDATE
} from '@shared/constants'

const { chatDbMock, ipcMainHandleMock, configStoreMock, measureContextUsageMock } = vi.hoisted(() => ({
  ipcMainHandleMock: vi.fn(),
  configStoreMock: { getConfig: vi.fn() },
  measureContextUsageMock: vi.fn(),
  chatDbMock: {
    saveMessage: vi.fn(),
    getAllMessages: vi.fn((): any[] => []),
    getMessageById: vi.fn(),
    getMessageByIds: vi.fn((): any[] => []),
    getMessagesByChatId: vi.fn((): any[] => []),
    getMessagesByChatUuid: vi.fn((): any[] => []),
    updateMessage: vi.fn(),
    patchMessageUiState: vi.fn(),
    deleteMessage: vi.fn(),
    getReadyToolResultCompactionsByMessageIds: vi.fn((): any[] => []),
    saveCompressedSummary: vi.fn(),
    getCompressedSummariesByChatId: vi.fn(),
    getActiveCompressedSummariesByChatId: vi.fn(),
    updateCompressedSummaryStatus: vi.fn(),
    deleteCompressedSummary: vi.fn()
  }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: ipcMainHandleMock
  }
}))

vi.mock('@main/db/chat', () => ({
  chatDb: chatDbMock
}))

vi.mock('@main/hosts/chat/config/AppConfigStore', () => ({
  AppConfigStore: class {
    getConfig(): unknown {
      return configStoreMock.getConfig()
    }
  }
}))

vi.mock('@main/orchestration/chat/maintenance/MessageCompressionService', () => ({
  compressionService: {
    measureContextUsage: measureContextUsageMock
  }
}))

vi.mock('@tools/registry', () => ({
  embeddedToolsRegistry: {
    getToolMetadata: vi.fn(() => ({
      resultCompaction: {
        enabled: true,
        level: 'balanced',
        compactorId: 'web-document'
      }
    }))
  }
}))

vi.mock('@main/db/DatabaseService', () => ({
  default: {
    saveMessage: vi.fn(),
    getAllMessages: vi.fn(),
    getMessageById: vi.fn(),
    getMessageByIds: vi.fn(),
    getMessagesByChatId: vi.fn(),
    getMessagesByChatUuid: vi.fn(),
    updateMessage: vi.fn(),
    patchMessageUiState: vi.fn(),
    deleteMessage: vi.fn(),
    saveCompressedSummary: vi.fn(),
    getCompressedSummariesByChatId: vi.fn(),
    getActiveCompressedSummariesByChatId: vi.fn(),
    updateCompressedSummaryStatus: vi.fn(),
    deleteCompressedSummary: vi.fn()
  }
}))

vi.mock('@main/logging/LogService', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}))

describe('registerMessageHandlers', () => {
  beforeEach(() => {
    ipcMainHandleMock.mockReset()
    vi.clearAllMocks()
  })

  it('registers the chat context usage handler', async () => {
    const { registerMessageHandlers } = await import('../messages')

    registerMessageHandlers()

    const registeredChannels = ipcMainHandleMock.mock.calls.map(([channel]) => channel)

    expect(registeredChannels).toContain(DB_CHAT_CONTEXT_USAGE_GET)
  })

  it('measures chat context usage with the resolved model window', async () => {
    configStoreMock.getConfig.mockReturnValue({
      compression: { enabled: true, autoCompress: true, triggerTokenRatio: 0.7 },
      accounts: [
        {
          id: 'account-1',
          label: 'Account 1',
          providerId: 'provider-1',
          apiUrl: 'https://example.com/v1',
          apiKey: 'key',
          models: [{ id: 'model-1', label: 'Model 1', type: 'llm', contextWindowTokens: 200000 }]
        }
      ]
    })
    measureContextUsageMock.mockReturnValue({
      usedTokenCount: 74000,
      contextWindowTokens: 200000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 140000
    })
    const { registerMessageHandlers } = await import('../messages')

    registerMessageHandlers()
    const handler = ipcMainHandleMock.mock.calls.find(
      ([channel]) => channel === DB_CHAT_CONTEXT_USAGE_GET
    )?.[1]
    const usage = await handler({}, { chatId: 4, modelId: 'model-1', accountId: 'account-1' })

    expect(usage).toEqual({
      usedTokenCount: 74000,
      contextWindowTokens: 200000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 140000
    })
    expect(measureContextUsageMock).toHaveBeenCalledWith(
      4,
      expect.objectContaining({ id: 'model-1', contextWindowTokens: 200000 }),
      undefined,
      { enabled: true, autoCompress: true, triggerTokenRatio: 0.7 }
    )
  })

  it('still measures when the requested model is not in the config', async () => {
    configStoreMock.getConfig.mockReturnValue({ accounts: [] })
    measureContextUsageMock.mockReturnValue({
      usedTokenCount: 12,
      contextWindowTokens: undefined,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: undefined
    })
    const { registerMessageHandlers } = await import('../messages')

    registerMessageHandlers()
    const handler = ipcMainHandleMock.mock.calls.find(
      ([channel]) => channel === DB_CHAT_CONTEXT_USAGE_GET
    )?.[1]

    await handler({}, { chatId: 4, modelId: 'unknown-model' })

    expect(measureContextUsageMock).toHaveBeenCalledWith(
      4,
      expect.objectContaining({ id: 'unknown-model' }),
      undefined,
      undefined
    )
  })

  it('rejects an invalid context usage request without measuring', async () => {
    const { registerMessageHandlers } = await import('../messages')

    registerMessageHandlers()
    const handler = ipcMainHandleMock.mock.calls.find(
      ([channel]) => channel === DB_CHAT_CONTEXT_USAGE_GET
    )?.[1]

    await expect(handler({}, { chatId: 0, modelId: '' })).resolves.toBeNull()
    expect(measureContextUsageMock).not.toHaveBeenCalled()
  })

  it('registers chat-scoped message handlers', async () => {
    const { registerMessageHandlers } = await import('../messages')

    registerMessageHandlers()

    const registeredChannels = ipcMainHandleMock.mock.calls.map(([channel]) => channel)

    expect(registeredChannels).toContain(DB_MESSAGE_SAVE)
    expect(registeredChannels).toContain(DB_MESSAGE_GET_ALL)
    expect(registeredChannels).toContain(DB_MESSAGE_GET_BY_ID)
    expect(registeredChannels).toContain(DB_MESSAGE_GET_BY_IDS)
    expect(registeredChannels).toContain(DB_MESSAGE_GET_BY_CHAT_ID)
    expect(registeredChannels).toContain(DB_MESSAGE_GET_BY_CHAT_UUID)
    expect(registeredChannels).toContain(DB_MESSAGE_UPDATE)
    expect(registeredChannels).toContain(DB_MESSAGE_PATCH_UI_STATE)
    expect(registeredChannels).toContain(DB_MESSAGE_DELETE)
  })

  it('returns raw tool-result content when a ready compaction exists', async () => {
    chatDbMock.getMessagesByChatUuid.mockReturnValue([{
      id: 42,
      chatUuid: 'chat-1',
      body: {
        role: 'tool',
        name: 'web_fetch',
        toolCallId: 'call-42',
        content: 'raw result',
        segments: []
      }
    }])
    chatDbMock.getReadyToolResultCompactionsByMessageIds.mockReturnValue([{
      id: 7,
      messageId: 42,
      toolName: 'web_fetch',
      toolCallId: 'call-42',
      level: 'balanced',
      status: 'ready',
      content: 'compact result',
      originalHash: 'ready-hash',
      originalCharacters: 10,
      compactedCharacters: 7,
      estimatedTokens: 2,
      compactorId: 'web-document',
      compactorVersion: 1,
      attempts: 1,
      createdAt: 1,
      updatedAt: 2
    }])
    const { registerMessageHandlers } = await import('../messages')

    registerMessageHandlers()
    const handler = ipcMainHandleMock.mock.calls.find(
      ([channel]) => channel === DB_MESSAGE_GET_BY_CHAT_UUID
    )?.[1]
    const messages = await handler({}, 'chat-1')

    expect(messages[0].body.content).toBe('raw result')
    expect(chatDbMock.getReadyToolResultCompactionsByMessageIds).not.toHaveBeenCalled()
  })

})
