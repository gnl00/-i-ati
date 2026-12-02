import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUN_EVENTS } from '@shared/run/events'

const {
  emitterInstances,
  runtimeRunnerMock,
  updateChatMock,
  updateMessageMock,
  generateTitleMock,
  compressionMock
} = vi.hoisted(() => ({
  emitterInstances: [] as Array<{ emit: ReturnType<typeof vi.fn>; setChatMeta: ReturnType<typeof vi.fn> }>,
  runtimeRunnerMock: vi.fn(async () => ({
    runtimeResult: {
      state: 'completed' as const,
      stepResult: {}
    },
    stepCommitter: {
      getFinalAssistantMessage: vi.fn(() => ({
        id: 102,
        chatId: 1,
        chatUuid: 'chat-1',
        body: {
          role: 'assistant',
          content: '',
          segments: [],
          typewriterCompleted: false
        }
      })),
      getLastUsage: vi.fn(() => undefined)
    }
  })),
  updateChatMock: vi.fn(),
  updateMessageMock: vi.fn(),
  generateTitleMock: vi.fn(async () => ({ type: 'text', content: 'generated title' })),
  compressionMock: vi.fn(async () => ({ success: true }))
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp')
  }
}))

vi.mock('../infrastructure', () => {
  class RunEventEmitter {
    emit = vi.fn()
    setChatMeta = vi.fn()

    constructor() {
      emitterInstances.push(this)
    }
  }

  class RunEventEmitterFactory {
    create() {
      return new RunEventEmitter()
    }

    createOptional(meta: { submissionId?: string }) {
      if (!meta.submissionId) {
        return null
      }
      return this.create()
    }
  }

  return {
    RunEventEmitter,
    RunEventEmitterFactory,
    ToolConfirmationManager: class {
      request = vi.fn(async () => ({ approved: true }))
      submit = vi.fn()
      cancelForSubmission = vi.fn()
    },
    ToolQuestionManager: class {
      request = vi.fn(async () => ({ status: 'unavailable' }))
      submit = vi.fn(() => ({ ok: false, reason: 'not_found' }))
      listPending = vi.fn(() => [])
      cancelForSubmission = vi.fn()
    }
  }
})

vi.mock('../runtime/DefaultMainAgentRuntimeRunner', () => ({
  DefaultMainAgentRuntimeRunner: class {
    run = runtimeRunnerMock
  }
}))

vi.mock('@main/notifications/AgentNotificationSink', () => ({
  AgentNotificationSink: class {}
}))

vi.mock('@main/agent/tools', () => ({
  ToolExecutor: class {
    execute = vi.fn(async () => [])
  }
}))

vi.mock('@main/agent', () => ({
  agent: generateTitleMock
}))

vi.mock('@main/services/userInfo/UserInfoService', () => ({
  default: {
    getUserInfo: vi.fn(async () => ({
      info: {
        name: '',
        preferredAddress: '',
        basicInfo: '',
        preferences: '',
        updatedAt: 0
      },
      isEmpty: true,
      exists: false,
      filePath: '/tmp/user-info.md'
    }))
  }
}))

vi.mock('@main/db/DatabaseService', () => ({
  default: {
    getConfig: vi.fn(() => ({
      accounts: [{
        id: 'account-1',
        providerId: 'provider-1',
        apiUrl: 'https://example.com/v1',
        apiKey: 'key',
        models: [{ id: 'model-1', label: 'model-1', type: 'llm' }]
      }],
      providerDefinitions: [{
        id: 'provider-1',
        adapterPluginId: 'openai-chat-compatible-adapter',
        requestOverrides: undefined
      }],
      tools: {
        mainModel: {
          accountId: 'account-1',
          modelId: 'model-1'
        }
      },
      compression: {
        enabled: false,
        autoCompress: false,
        triggerTokenRatio: 0.7
      }
    })),
    getChatById: vi.fn((chatId: number) => ({
      id: chatId,
      uuid: 'chat-1',
      title: 'NewChat',
      messages: [],
      modelRef: {
        accountId: 'account-1',
        modelId: 'model-1'
      },
      workspacePath: './workspaces/chat-1',
      userInstruction: '',
      createTime: 1,
      updateTime: 1
    })),
    getChatByUuid: vi.fn(() => undefined),
    getMessagesByChatId: vi.fn(() => []),
    getMessagesByChatUuid: vi.fn(() => []),
    getMessagesForModel: vi.fn(() => ({ messages: [], summary: null })),
    getMessageByIds: vi.fn(() => []),
    saveMessage: vi.fn()
      .mockReturnValueOnce(101)
      .mockReturnValueOnce(102)
      .mockReturnValue(103),
    updateChat: updateChatMock,
    updateMessage: updateMessageMock,
    getEmotionState: vi.fn(() => null),
    upsertEmotionState: vi.fn(),
    transitionEmotionState: vi.fn((
      transition: (previous: EmotionStateSnapshot | undefined) => unknown
    ) => transition(undefined)),
    getActiveCompressedSummariesByChatId: vi.fn(() => []),
    getSkills: vi.fn(() => []),
    getConfigValue: vi.fn(() => undefined),
    getPlugins: vi.fn(() => [])
  }
}))

vi.mock('@main/orchestration/chat/maintenance/MessageCompressionService', () => ({
  compressionService: {
    analyzeCompressionStrategy: vi.fn(() => ({
      shouldCompress: true,
      usedTokenCount: 900,
      compressedMessageCount: 2,
      existingSummaries: []
    })),
    resolveContextWindowTokens: vi.fn(() => 1000),
    resolveTriggerTokenRatio: vi.fn(() => 0.7),
    compress: compressionMock
  }
}))

vi.mock('@main/orchestration/chat/maintenance/TitleGenerationService', async () => {
  const actual = await vi.importActual<typeof import('@main/orchestration/chat/maintenance/TitleGenerationService')>(
    '@main/orchestration/chat/maintenance/TitleGenerationService'
  )
  return {
    ...actual,
    generateTitle: generateTitleMock
  }
})

vi.mock('@main/logging/LogService', () => ({
  createLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}))

vi.mock('@shared/prompts', () => ({
  systemPrompt: vi.fn(() => 'system prompt'),
  buildUserInfoSystemPrompt: vi.fn(() => ''),
  buildUserInfoContextContent: vi.fn(() => '<user_info_context>{}</user_info_context>'),
  buildEmotionSystemPrompt: vi.fn(() => ''),
  buildSkillsSystemPrompt: vi.fn(() => ''),
  buildUserInstructionPrompt: vi.fn(() => '')
}))

vi.mock('@shared/services/skills/SkillPromptBuilder', () => ({
  buildSkillsPrompt: vi.fn(() => '')
}))

vi.mock('@main/services/skills/SkillService', () => ({
  SkillService: {
    listSkills: vi.fn(async () => []),
    getSkillContent: vi.fn(async () => '')
  }
}))

vi.mock('@tools/registry', () => ({
  embeddedToolsRegistry: {
    getAllTools: vi.fn(() => [])
  }
}))

import { RunService } from '../index'
import DatabaseService from '@main/db/DatabaseService'

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('RunService', () => {
  beforeEach(() => {
    emitterInstances.length = 0
    runtimeRunnerMock.mockReset()
    runtimeRunnerMock.mockResolvedValue({
      runtimeResult: {
        state: 'completed',
        stepResult: {}
      },
      stepCommitter: {
        getFinalAssistantMessage: vi.fn(() => ({
          id: 102,
          chatId: 1,
          chatUuid: 'chat-1',
          body: {
            role: 'assistant',
            content: '',
            segments: [],
            typewriterCompleted: false
          }
        })),
        getLastUsage: vi.fn(() => undefined)
      }
    })
    updateChatMock.mockReset()
    updateMessageMock.mockReset()
    generateTitleMock.mockReset()
    generateTitleMock.mockResolvedValue({ type: 'text', content: 'generated title' })
    compressionMock.mockReset()
    compressionMock.mockResolvedValue({ success: true })
    ;(DatabaseService.getConfig as any).mockReturnValue({
      accounts: [{
        id: 'account-1',
        providerId: 'provider-1',
        apiUrl: 'https://example.com/v1',
        apiKey: 'key',
        models: [{ id: 'model-1', label: 'model-1', type: 'llm' }]
      }],
      providerDefinitions: [{
        id: 'provider-1',
        adapterPluginId: 'openai-chat-compatible-adapter',
        requestOverrides: undefined
      }],
      tools: {
        mainModel: {
          accountId: 'account-1',
          modelId: 'model-1'
        }
      },
      compression: {
        enabled: false,
        autoCompress: false,
        triggerTokenRatio: 0.7
      }
    })
    ;(DatabaseService.saveMessage as any).mockReset()
    ;(DatabaseService.saveMessage as any)
      .mockReturnValueOnce(101)
      .mockReturnValueOnce(102)
      .mockReturnValue(103)
  })

  it('returns a handle immediately without waiting for loop completion', async () => {
    const deferred = createDeferred<Awaited<ReturnType<typeof runtimeRunnerMock>>>()
    runtimeRunnerMock.mockReturnValueOnce(deferred.promise)

    const service = new RunService()
    const handle = service.submit({
      submissionId: 'submission-1',
      chatId: 1,
      modelRef: { accountId: 'account-1', modelId: 'model-1' },
      input: {
        textCtx: 'hello',
        mediaCtx: [],
        stream: true
      }
    })

    expect(handle.submissionId).toBe('submission-1')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(runtimeRunnerMock).toHaveBeenCalledTimes(1)
    expect(emitterInstances[0]?.emit).toHaveBeenCalledWith(RUN_EVENTS.RUN_ACCEPTED, {
      accepted: true,
      submissionId: 'submission-1'
    })

    deferred.resolve({
      runtimeResult: {
        state: 'completed',
        stepResult: {}
      },
      stepCommitter: {
        getFinalAssistantMessage: vi.fn(() => ({
          id: 102,
          chatId: 1,
          chatUuid: 'chat-1',
          body: {
            role: 'assistant',
            content: '',
            segments: [],
            typewriterCompleted: false
          }
        })),
        getLastUsage: vi.fn(() => undefined)
      }
    })
    await deferred.promise
  })

  it('does not wait for post-run title or compression jobs before resolving execute', async () => {
    const titleDeferred = createDeferred<any>()
    const compressionDeferred = createDeferred<any>()
    generateTitleMock.mockReturnValueOnce(titleDeferred.promise)
    compressionMock.mockReturnValueOnce(compressionDeferred.promise)
    ;(DatabaseService.getConfig as any).mockReturnValue({
      accounts: [{
        id: 'account-1',
        providerId: 'provider-1',
        apiUrl: 'https://example.com/v1',
        apiKey: 'key',
        models: [{ id: 'model-1', label: 'model-1', type: 'llm' }]
      }],
      providerDefinitions: [{
        id: 'provider-1',
        adapterPluginId: 'openai-chat-compatible-adapter',
        requestOverrides: undefined
      }],
      tools: {
        mainModel: {
          accountId: 'account-1',
          modelId: 'model-1'
        }
      },
      compression: {
        enabled: true,
        autoCompress: true,
        triggerTokenRatio: 0.7
      }
    })

    const service = new RunService()
    const handle = service.submit({
      submissionId: 'submission-2',
      chatId: 1,
      modelRef: { accountId: 'account-1', modelId: 'model-1' },
      input: {
        textCtx: 'generate title later',
        mediaCtx: [],
        stream: true
      }
    })

    const result = await handle.completion
    expect(result).toEqual({
      userMessageId: 101,
      assistantMessageId: 102,
      usage: undefined,
      state: 'completed'
    })
    await Promise.resolve()
    expect(generateTitleMock).toHaveBeenCalledTimes(1)
    expect(compressionMock).toHaveBeenCalledTimes(1)
    expect(emitterInstances.some(instance =>
      instance.emit.mock.calls.some(call => call[0] === RUN_EVENTS.RUN_COMPLETED)
    )).toBe(true)

    titleDeferred.resolve({ type: 'text', content: 'async title' })
    compressionDeferred.resolve({ success: true })
    await Promise.all([titleDeferred.promise, compressionDeferred.promise])
  })
})
