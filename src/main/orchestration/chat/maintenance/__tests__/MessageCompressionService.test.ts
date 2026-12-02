import { beforeEach, describe, expect, it, vi } from 'vitest'

const { databaseMock, loggerMock, agentMock } = vi.hoisted(() => ({
  databaseMock: {
    getActiveCompressedSummariesByChatId: vi.fn(),
    getMessagesByChatId: vi.fn(),
    updateCompressedSummaryStatus: vi.fn(),
    saveCompressedSummary: vi.fn()
  },
  loggerMock: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  },
  agentMock: vi.fn()
}))

vi.mock('@main/db/DatabaseService', () => ({
  default: databaseMock
}))

vi.mock('@main/agent/runtime/context/ContextCompactor', () => ({
  compactContext: agentMock
}))

vi.mock('@main/logging/LogService', () => ({
  createLogger: vi.fn(() => loggerMock)
}))

import { MessageCompressionService, type MeasuredCompressionStrategy } from '../MessageCompressionService'
import { MESSAGE_SOURCE } from '@shared/messages/messageSources'

const config: CompressionConfig = {
  enabled: true,
  autoCompress: true,
  triggerTokenRatio: 0.7
}

const model: AccountModel = {
  id: 'model-1',
  label: 'Model 1',
  type: 'llm',
  contextWindowTokens: 1000
}

const account: ProviderAccount = {
  id: 'account-1',
  providerId: 'provider-1',
  label: 'Account 1',
  apiUrl: 'https://example.com/v1',
  apiKey: 'key',
  models: []
}

const providerDefinition: ProviderDefinition = {
  id: 'provider-1',
  displayName: 'Provider 1',
  adapterPluginId: 'openai-chat-compatible-adapter'
}

const message = (
  id: number,
  role: ChatMessage['role'],
  content: ChatMessage['content'],
  tokens?: number,
  overrides: Partial<ChatMessage> = {}
): MessageEntity => ({
  id,
  chatId: 1,
  chatUuid: 'chat-1',
  body: {
    role,
    content,
    segments: [],
    ...overrides
  },
  tokens
})

describe('MessageCompressionService', () => {
  beforeEach(() => {
    databaseMock.getActiveCompressedSummariesByChatId.mockReset()
    databaseMock.getMessagesByChatId.mockReset()
    databaseMock.updateCompressedSummaryStatus.mockReset()
    databaseMock.saveCompressedSummary.mockReset()
    loggerMock.debug.mockReset()
    loggerMock.info.mockReset()
    loggerMock.warn.mockReset()
    loggerMock.error.mockReset()
    agentMock.mockReset()
  })

  it('excludes both legacy and explicitly tagged delivery copies from summary selection', () => {
    const service = new MessageCompressionService()
    const history = Array.from({ length: 5 }, (_, index) => [
      message(index * 2 + 1, 'user', 'request'),
      message(index * 2 + 2, 'assistant', 'reply', 200)
    ]).flat()
    const expected = service.analyzeCompressionStrategy(history, [], model, config)
    const deliveries = [
      message(100, 'assistant', 'legacy copy', 900, {
        source: 'telegram',
        host: { type: 'telegram', direction: 'outbound', peerId: '123' }
      }),
      message(101, 'assistant', 'delivery copy', 900, {
        source: 'telegram_delivery'
      })
    ]
    const interleaved = [...history.slice(0, 3), ...deliveries, ...history.slice(3)]
    expect(service.analyzeCompressionStrategy(interleaved, [], model, config)).toEqual(expected)
  })

  it('compares tokenized input against the configured prewarm threshold', () => {
    const service = new MessageCompressionService()

    expect(service.shouldCompress(699, 1000, config)).toBe(false)
    expect(service.shouldCompress(700, 1000, config)).toBe(true)
  })

  it('reuses a measured selection until the active coverage changes', async () => {
    const service = new MessageCompressionService()
    const count = vi.spyOn(service, 'countContextTokens')
    const messages = [message(1, 'user', 'old question'), message(2, 'assistant', 'answer '.repeat(1000)),
      message(3, 'user', 'new question')]
    const job = { messages, chatId: 1, chatUuid: 'chat-1', model, account, providerDefinition, config }
    databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue([])
    agentMock.mockResolvedValue('summary')
    const strategy = service.analyzeCompressionStrategy(messages, [], model, config)
    expect((await service.compress(job, strategy)).success).toBe(true)
    expect(count).toHaveBeenCalledTimes(1)
    databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue([{ id: 1, messageIds: [1, 2] }])
    const fresh = await service.compress(job, strategy)
    expect(fresh.error).toBe('No need to compress')
    expect(count).toHaveBeenCalledTimes(2)
    expect(agentMock).toHaveBeenCalledTimes(1)
  })

  it('prewarms older history while retaining the current turn', () => {
    const service = new MessageCompressionService()
    const messages = [
      message(1, 'user', 'old user'),
      message(2, 'assistant', 'old assistant', 200),
      message(3, 'user', 'new user'),
      message(4, 'assistant', 'new assistant\n'.repeat(400), 700),
      message(5, 'user', 'latest user 1'),
      message(6, 'assistant', 'latest assistant 1'),
      message(7, 'user', 'latest user 2'),
      message(8, 'assistant', 'latest assistant 2'),
      message(9, 'user', 'latest user 3'),
      message(10, 'assistant', 'latest assistant 3')
    ]
    const summaries: CompressedSummaryEntity[] = [
      {
        id: 9,
        chatId: 1,
        chatUuid: 'chat-1',
        messageIds: [1, 2],
        startMessageId: 1,
        endMessageId: 2,
        summary: 'old summary',
        compressedAt: 100,
        status: 'active'
      }
    ]

    const strategy = service.analyzeCompressionStrategy(messages, summaries, model, config)

    expect(strategy).toMatchObject({
      shouldCompress: true,
      messagesToCompress: [3, 4, 5, 6, 7, 8],
      messagesToKeep: [9, 10],
      existingSummaries: summaries
    })
  })

  it('keeps tool results with their assistant message pair', () => {
    const service = new MessageCompressionService()
    const messages = [
      message(1, 'user', 'old user'),
      message(2, 'assistant', 'old assistant', 200),
      message(3, 'user', 'new user'),
      message(4, 'assistant', 'new assistant\n'.repeat(400), 700),
      message(5, 'user', 'latest user 1'),
      message(6, 'assistant', 'latest assistant 1', undefined, {
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: {
              name: 'plan',
              arguments: '{"action":"get_current_chat"}'
            }
          }
        ]
      }),
      message(7, 'tool', '{"success":true}', undefined, {
        toolCallId: 'call-1'
      }),
      message(8, 'user', 'latest user 2'),
      message(9, 'assistant', 'latest assistant 2'),
      message(10, 'user', 'latest user 3'),
      message(11, 'assistant', 'latest assistant 3')
    ]
    const summaries: CompressedSummaryEntity[] = [
      {
        id: 9,
        chatId: 1,
        chatUuid: 'chat-1',
        messageIds: [1, 2],
        startMessageId: 1,
        endMessageId: 2,
        summary: 'old summary',
        compressedAt: 100,
        status: 'active'
      }
    ]

    const strategy = service.analyzeCompressionStrategy(messages, summaries, model, config)

    expect(strategy).toMatchObject({
      shouldCompress: true,
      messagesToCompress: [3, 4, 5, 6, 7, 8, 9],
      messagesToKeep: [10, 11],
      existingSummaries: summaries
    })
  })

  it('keeps hidden vision observations with their visible user message pair', () => {
    const service = new MessageCompressionService()
    const visibleImageContent: VLMContent[] = [
      {
        type: 'image_url',
        image_url: {
          url: 'data:image/png;base64,visible-image',
          detail: 'auto'
        }
      },
      {
        type: 'text',
        text: 'what is shown here?'
      }
    ]
    const messages = [
      message(1, 'user', 'old user'),
      message(2, 'assistant', 'old assistant\n'.repeat(400), 700),
      message(3, 'user', visibleImageContent),
      message(4, 'user', '<vision_observation>summary</vision_observation>', undefined, {
        source: MESSAGE_SOURCE.VISION_OBSERVATION
      }),
      message(5, 'assistant', 'image answer'),
      message(6, 'user', 'latest user 2'),
      message(7, 'assistant', 'latest assistant 2'),
      message(8, 'user', 'latest user 3'),
      message(9, 'assistant', 'latest assistant 3')
    ]

    const strategy = service.analyzeCompressionStrategy(messages, [], model, config)

    expect(strategy).toMatchObject({
      shouldCompress: true,
      messagesToCompress: [1, 2, 3, 4, 5, 6, 7],
      messagesToKeep: [8, 9],
      existingSummaries: []
    })
  })

  it('does not trigger from cumulative response usage when actual input is small', () => {
    const service = new MessageCompressionService()
    const messages = [
      message(1, 'user', 'old user'),
      message(2, 'assistant', 'old assistant', 200),
      message(3, 'user', 'new user'),
      message(4, 'assistant', 'large assistant', 700)
    ]
    const summaries: CompressedSummaryEntity[] = [
      {
        id: 9,
        chatId: 1,
        chatUuid: 'chat-1',
        messageIds: [1],
        startMessageId: 1,
        endMessageId: 1,
        summary: 'old summary',
        compressedAt: 100,
        status: 'active'
      }
    ]

    const strategy = service.analyzeCompressionStrategy(messages, summaries, model, config)

    expect(strategy).toMatchObject({
      shouldCompress: false,
      messagesToCompress: [],
      messagesToKeep: [2, 3, 4],
      existingSummaries: summaries
    })
  })

  it('saves a cumulative summary with tokenized input used for triggering', async () => {
    const service = new MessageCompressionService()
    const messages = [
      message(1, 'user', 'old user'),
      message(2, 'assistant', 'old assistant', 200),
      message(3, 'user', 'new user'),
      message(4, 'assistant', 'new assistant\n'.repeat(400), 700),
      message(5, 'user', 'latest user 1'),
      message(6, 'assistant', 'latest assistant 1'),
      message(7, 'user', 'latest user 2'),
      message(8, 'assistant', 'latest assistant 2'),
      message(9, 'user', 'latest user 3'),
      message(10, 'assistant', 'latest assistant 3')
    ]
    const summaries: CompressedSummaryEntity[] = [
      {
        id: 9,
        chatId: 1,
        chatUuid: 'chat-1',
        messageIds: [1, 2],
        startMessageId: 1,
        endMessageId: 2,
        summary: 'old summary',
        compressedAt: 100,
        status: 'active'
      }
    ]

    databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue(summaries)
    databaseMock.saveCompressedSummary.mockReturnValue(42)
    agentMock.mockResolvedValue('new summary')

    const result = await service.compress({
      chatId: 1,
      chatUuid: 'chat-1',
      messages,
      model,
      account,
      providerDefinition,
      config
    })

    const expectedUsedTokenCount = service.countContextTokens(messages.slice(2), model.id)
      + service.estimateTokenCount('old summary', model.id)

    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        summaryId: 42,
        messageIds: [1, 2, 3, 4, 5, 6, 7, 8],
        usedTokenCount: expectedUsedTokenCount,
        contextWindowTokens: 1000,
        triggerTokenRatio: 0.7
      })
    )
    expect(databaseMock.updateCompressedSummaryStatus).toHaveBeenCalledWith(9, 'superseded')
    expect(databaseMock.saveCompressedSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        messageIds: [1, 2, 3, 4, 5, 6, 7, 8],
        startMessageId: 1,
        endMessageId: 8,
        summary: 'new summary',
        usedTokenCountAtCompression: expectedUsedTokenCount,
        status: 'active'
      })
    )
  })

  it('logs the token-ratio compression decision', async () => {
    const service = new MessageCompressionService()
    databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue([])

    await service.compress({
      chatId: 1,
      chatUuid: 'chat-1',
      messages: [message(1, 'user', 'user'), message(2, 'assistant', 'assistant', 699)],
      model,
      account,
      providerDefinition,
      config,
      usage: {
        promptTokens: 600,
        completionTokens: 99,
        totalTokens: 699,
        promptCacheHitTokens: 480,
        promptCacheMissTokens: 120,
        promptCacheWriteTokens: 32,
        reasoningTokens: 12
      }
    })

    expect(loggerMock.info).toHaveBeenCalledWith(
      'compression.strategy.evaluated',
      expect.objectContaining({
        chatId: 1,
        chatUuid: 'chat-1',
        modelId: 'model-1',
        usedTokenCount: service.countContextTokens(
          [message(1, 'user', 'user'), message(2, 'assistant', 'assistant', 699)],
          model.id
        ),
        contextWindowTokens: 1000,
        triggerTokenRatio: 0.7,
        thresholdTokenCount: 700,
        tokenUsageRatio: expect.any(Number),
        runPromptTokens: 600,
        runCompletionTokens: 99,
        runTotalTokens: 699,
        runPromptCacheHitTokens: 480,
        runPromptCacheMissTokens: 120,
        runPromptCacheWriteTokens: 32,
        runReasoningTokens: 12,
        decisionBasis: 'tokenized_summary_input',
        shouldCompress: false,
        decisionReason: 'below_threshold'
      })
    )
  })

  it('preserves task-plan tool status in the summary request input', async () => {
    const service = new MessageCompressionService()
    agentMock.mockResolvedValue('summary')

    await service.generateSummary(
      [
        message(1, 'user', '使用 plan 制定分步计划'),
        message(2, 'assistant', '计划已建好，7 步。要开始执行吗？', undefined, {
          toolCalls: [
            {
              id: 'call-plan',
              type: 'function',
              function: {
                name: 'plan',
                arguments: JSON.stringify({
                  action: 'create',
                  goal: '完成新品去重代码落地',
                  status: 'pending',
                  steps: [
                    {
                      id: '1',
                      title: '创建 NewProductRecord.java 实体',
                      status: 'todo'
                    }
                  ]
                })
              }
            }
          ]
        }),
        message(
          3,
          'tool',
          JSON.stringify({
            success: true,
            plan: {
              id: 'plan-1',
              status: 'pending',
              steps: [
                {
                  id: '1',
                  title: '创建 NewProductRecord.java 实体',
                  status: 'todo'
                }
              ]
            }
          }),
          undefined,
          {
            toolCallId: 'call-plan'
          }
        )
      ],
      model,
      account,
      providerDefinition,
      'previous summary'
    )

    const request = agentMock.mock.calls[0][0]
    expect(request.previousSummary).toBe('previous summary')
    expect(request.requestSpec).toMatchObject({
      model: model.id,
      adapterPluginId: providerDefinition.adapterPluginId
    })
    const prompt = request.text

    expect(prompt).toContain('<user id="1">')
    expect(prompt).toContain('<assistant id="2">')
    expect(prompt).toContain('<tool name="plan" call_id="call-plan">')
    expect(prompt).toContain('<param>')
    expect(prompt).toContain('<result message_id="3">')
    expect(prompt).toContain('"status": "pending"')
    expect(prompt).toContain('"status": "todo"')
    expect(prompt).toContain('</tool>')
    expect(prompt).not.toContain('<tool_result id="3"')
    expect(prompt).toContain('pending')
  })

  it('keeps raw image data out of the compactor request input', async () => {
    const service = new MessageCompressionService()
    agentMock.mockResolvedValue('summary')

    await service.generateSummary(
      [
        message(11, 'user', [
          {
            type: 'image_url',
            image_url: {
              url: 'data:image/jpeg;base64,secret-image-data',
              detail: 'high'
            }
          },
          {
            type: 'text',
            text: 'what is in this image?'
          }
        ])
      ],
      model,
      account,
      providerDefinition
    )

    const prompt = agentMock.mock.calls[0][0].text as string

    expect(prompt).toContain('[Image omitted from compression input] #1')
    expect(prompt).toContain('what is in this image?')
    expect(prompt).not.toContain('data:image')
    expect(prompt).not.toContain('secret-image-data')
  })

  describe('measureContextUsage', () => {
    const activeSummary = (
      id: number,
      messageIds: number[],
      summaryTokenCount?: number,
      status: 'active' | 'superseded' = 'active'
    ): CompressedSummaryEntity => ({
      id,
      chatId: 1,
      chatUuid: 'chat-1',
      messageIds,
      startMessageId: messageIds[0] ?? 1,
      endMessageId: messageIds.at(-1) ?? 1,
      summary: 'compacted transcript summary',
      summaryTokenCount,
      compressedAt: 1,
      status
    })

    it('counts the active summary on top of the uncompressed transcript', () => {
      const service = new MessageCompressionService()
      const messages = [
        message(1, 'user', 'old question'),
        message(2, 'assistant', 'old answer'),
        message(3, 'user', 'new question'),
        message(4, 'assistant', 'new answer')
      ]
      const summaries = [activeSummary(9, [1, 2], 120)]
      databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue(summaries)
      databaseMock.getMessagesByChatId.mockReturnValue(messages)

      const usage = service.measureContextUsage(1, model, undefined, config)

      expect(databaseMock.getMessagesByChatId).toHaveBeenCalledWith(1)
      expect(usage).toEqual({
        usedTokenCount: service.countContextTokens([messages[2], messages[3]], model.id) + 120,
        contextWindowTokens: 1000,
        triggerTokenRatio: 0.7,
        thresholdTokenCount: 700
      })
      expect(usage.usedTokenCount).toBe(
        service.analyzeCompressionStrategy(messages, summaries, model, config).usedTokenCount
      )
    })

    it('excludes covered messages and transport delivery copies from the measurement', () => {
      const service = new MessageCompressionService()
      const messages = [
        message(1, 'user', 'old question'),
        message(2, 'assistant', 'old answer'),
        message(3, 'user', 'new question'),
        message(4, 'assistant', 'new answer'),
        message(5, 'assistant', 'delivery copy', undefined, {
          source: 'telegram_delivery'
        })
      ]
      const summaries = [activeSummary(9, [1, 2], 0)]
      databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue(summaries)

      const usage = service.measureContextUsage(1, model, messages, config)
      const withoutDeliveryCopy = service.measureContextUsage(1, model, messages.slice(0, 4), config)

      expect(usage.usedTokenCount).toBe(withoutDeliveryCopy.usedTokenCount)
      expect(usage.usedTokenCount).toBe(
        service.countContextTokens([messages[2], messages[3]], model.id)
          + service.countActiveSummaryTokens(summaries, model.id)
      )
    })

    it('falls back to tokenizing the summary text when no stored count exists', () => {
      const service = new MessageCompressionService()
      const messages = [message(1, 'user', 'question'), message(2, 'assistant', 'answer')]
      const summaries = [activeSummary(9, [])]
      databaseMock.getActiveCompressedSummariesByChatId.mockReturnValue(summaries)
      databaseMock.getMessagesByChatId.mockReturnValue(messages)

      const usage = service.measureContextUsage(1, model, undefined, config)

      expect(usage.usedTokenCount).toBe(
        service.countContextTokens(messages, model.id)
          + service.estimateTokenCount('compacted transcript summary', model.id)
      )
      expect(service.countActiveSummaryTokens(summaries, model.id)).toBe(
        service.estimateTokenCount('compacted transcript summary', model.id)
      )
    })

    it('triggers compaction exactly at the measured threshold boundary', () => {
      const service = new MessageCompressionService()
      const messages = [
        message(1, 'user', 'first question'),
        message(2, 'assistant', 'first answer'),
        message(3, 'user', 'second question'),
        message(4, 'assistant', 'second answer')
      ]
      const baseline = service.countContextTokens(messages, model.id)

      const analyzeWith = (summaryTokens: number): MeasuredCompressionStrategy =>
        service.analyzeCompressionStrategy(
          messages,
          [activeSummary(9, [99], summaryTokens)],
          model,
          config
        )

      const below = analyzeWith(699 - baseline)
      const reached = analyzeWith(700 - baseline)

      expect(below.usedTokenCount).toBe(699)
      expect(below.shouldCompress).toBe(false)
      expect(reached.usedTokenCount).toBe(700)
      expect(reached.shouldCompress).toBe(true)
    })
  })
})
