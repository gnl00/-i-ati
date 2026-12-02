import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUN_EVENTS } from '@shared/run/events'
import type { PostRunJobInput } from '../types'

const {
  emitterInstances,
  compressionMock,
  strategyMock,
  summariesMock,
  windowMock,
  ratioMock,
  loggerMock
} = vi.hoisted(() => ({
  emitterInstances: [] as Array<{ emit: ReturnType<typeof vi.fn> }>,
  compressionMock: vi.fn(async () => ({ success: true })),
  strategyMock: vi.fn(),
  summariesMock: vi.fn(),
  windowMock: vi.fn(),
  ratioMock: vi.fn(),
  loggerMock: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }
}))

vi.mock('@main/orchestration/chat/run/infrastructure', () => {
  class RunEventEmitter {
    emit = vi.fn()

    constructor() {
      emitterInstances.push(this)
    }
  }

  class RunEventEmitterFactory {
    create(): RunEventEmitter {
      return new RunEventEmitter()
    }

    createOptional(meta: { submissionId?: string }): RunEventEmitter | null {
      if (!meta.submissionId) {
        return null
      }
      return this.create()
    }
  }

  return { RunEventEmitter, RunEventEmitterFactory }
})

vi.mock('@main/db/chat', () => ({
  chatDb: {
    getActiveCompressedSummariesByChatId: summariesMock
  }
}))

vi.mock('@main/logging/LogService', () => ({
  createLogger: vi.fn(() => loggerMock)
}))

vi.mock('@main/orchestration/chat/maintenance/MessageCompressionService', () => ({
  compressionService: {
    compress: compressionMock,
    analyzeCompressionStrategy: strategyMock,
    resolveContextWindowTokens: windowMock,
    resolveTriggerTokenRatio: ratioMock
  }
}))

import { CompressionJobService } from '../CompressionJobService'

const args = {
  submissionId: 'submission-1',
  chatEntity: {
    id: 1,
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
  },
  messageBuffer: [
    {
      id: 101,
      body: {
        role: 'user',
        content: 'hello',
        segments: []
      }
    }
  ],
  content: 'hello',
  modelContext: {
    model: { id: 'model-1', label: 'model-1', type: 'llm' },
    account: { id: 'account-1', label: 'account-1', providerId: 'provider-1', apiUrl: 'https://example.com', apiKey: 'key', models: [] },
    providerDefinition: { id: 'provider-1', displayName: 'provider-1', adapterPluginId: 'openai-chat-compatible-adapter' }
  }
} as PostRunJobInput

const config = {
  compression: {
    enabled: true,
    autoCompress: true,
    triggerTokenRatio: 0.7
  }
} as IAppConfig

const strategyWith = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  shouldCompress: true,
  usedTokenCount: 1200,
  compressedMessageCount: 4,
  messagesToCompress: [1, 2],
  messagesToKeep: [3, 4],
  existingSummaries: [],
  ...overrides
})

describe('CompressionJobService', () => {
  beforeEach(() => {
    emitterInstances.length = 0
    compressionMock.mockReset()
    compressionMock.mockResolvedValue({ success: true })
    strategyMock.mockReset()
    strategyMock.mockReturnValue(strategyWith())
    summariesMock.mockReset()
    summariesMock.mockReturnValue([])
    windowMock.mockReset()
    windowMock.mockReturnValue(1000)
    ratioMock.mockReset()
    ratioMock.mockReturnValue(0.7)
    Object.values(loggerMock).forEach(fn => fn.mockReset())
  })

  it('plans compression using the current history, active summaries and model strategy', () => {
    const summaries = [{ messageIds: [100] }]
    summariesMock.mockReturnValue(summaries)
    const service = new CompressionJobService()

    const plan = service.plan(args, config)

    expect(plan.strategy).toMatchObject({ shouldCompress: true })
    expect(plan.decision).toEqual({
      reason: 'threshold_reached',
      usedTokenCount: 1200,
      contextWindowTokens: 1000,
      thresholdTokenCount: 700,
      triggerTokenRatio: 0.7
    })
    expect(summariesMock).toHaveBeenCalledWith(1)
    expect(strategyMock).toHaveBeenCalledWith(
      args.messageBuffer, summaries, args.modelContext.model, config.compression
    )
  })

  it('logs the evaluated strategy once during planning', () => {
    new CompressionJobService().plan(args, config)

    expect(loggerMock.info).toHaveBeenCalledTimes(1)
    expect(loggerMock.info).toHaveBeenCalledWith(
      'compression.strategy.evaluated',
      expect.objectContaining({
        chatId: 1,
        chatUuid: 'chat-1',
        modelId: 'model-1',
        usedTokenCount: 1200,
        contextWindowTokens: 1000,
        thresholdTokenCount: 700,
        triggerTokenRatio: 0.7,
        decisionReason: 'threshold_reached',
        decisionStage: 'plan'
      })
    )
  })

  it('reports below_threshold without a strategy when the measurement stays under the trigger', () => {
    strategyMock.mockReturnValue(strategyWith({ shouldCompress: false, usedTokenCount: 699 }))
    const service = new CompressionJobService()

    const plan = service.plan(args, config)

    expect(plan.strategy).toBeUndefined()
    expect(plan.decision).toMatchObject({ reason: 'below_threshold', usedTokenCount: 699 })
    expect(compressionMock).not.toHaveBeenCalled()
    expect(emitterInstances).toHaveLength(0)
  })

  it('reports context_window_missing when the model has no usable window', () => {
    windowMock.mockReturnValue(undefined)
    strategyMock.mockReturnValue(strategyWith({ shouldCompress: false, usedTokenCount: 512 }))

    const plan = new CompressionJobService().plan(args, config)

    expect(plan.strategy).toBeUndefined()
    expect(plan.decision).toEqual({
      reason: 'context_window_missing',
      usedTokenCount: 512,
      contextWindowTokens: undefined,
      thresholdTokenCount: undefined,
      triggerTokenRatio: 0.7
    })
  })

  it.each([
    ['disabled', { compression: { ...config.compression, enabled: false } }, 'disabled'],
    ['auto_compress_disabled', { compression: { ...config.compression, autoCompress: false } }, 'auto_compress_disabled'],
    ['disabled', {}, 'disabled']
  ])('reports %s without measuring when compression is off (%#)', (_label, disabledConfig, reason) => {
    const plan = new CompressionJobService().plan(args, disabledConfig as IAppConfig)

    expect(plan.strategy).toBeUndefined()
    expect(plan.decision).toMatchObject({ reason, usedTokenCount: 0, triggerTokenRatio: 0.7 })
    expect(summariesMock).not.toHaveBeenCalled()
    expect(strategyMock).not.toHaveBeenCalled()
  })

  it('reports chat_missing without measuring for an unsaved chat', () => {
    const plan = new CompressionJobService().plan({
      ...args, chatEntity: { ...args.chatEntity, id: undefined }
    }, config)

    expect(plan.strategy).toBeUndefined()
    expect(plan.decision).toMatchObject({ reason: 'chat_missing', usedTokenCount: 0 })
    expect(summariesMock).not.toHaveBeenCalled()
  })

  it('emits completed when compression succeeds', async () => {
    const service = new CompressionJobService()
    const plan = service.plan(args, config)

    await service.run(args, config, plan.strategy!)
    expect(strategyMock).toHaveBeenCalledTimes(1)

    expect(compressionMock).toHaveBeenCalledTimes(1)
    expect(emitterInstances[0]?.emit).toHaveBeenCalledWith(RUN_EVENTS.COMPRESSION_STARTED, {
      messageCount: args.messageBuffer.length
    })
    expect(emitterInstances[0]?.emit).toHaveBeenCalledWith(RUN_EVENTS.COMPRESSION_COMPLETED, {
      result: { success: true }
    })
  })

  it('emits failed when compression returns an error result', async () => {
    const service = new CompressionJobService()
    compressionMock.mockResolvedValueOnce({
      success: false,
      error: 'compression failed'
    } as CompressionResult)

    await service.run(args, config, service.plan(args, config).strategy!)
    expect(strategyMock).toHaveBeenCalledTimes(1)

    expect(emitterInstances[0]?.emit).toHaveBeenCalledWith(RUN_EVENTS.COMPRESSION_FAILED, {
      error: {
        name: 'CompressionError',
        message: 'compression failed'
      },
      result: {
        success: false,
        error: 'compression failed'
      }
    })
  })
})
