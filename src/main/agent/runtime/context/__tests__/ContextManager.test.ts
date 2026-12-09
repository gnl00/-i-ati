import { describe, expect, it, vi } from 'vitest'
import { RequestTokenizer, resolveContextBudget } from '../RequestTokenizer'
import { ContextManager, type ContextManagerOptions } from '../ContextManager'
import type { PreparedUnifiedRequest } from '@main/request'
import type { ContextRecord, ContextToolResultRecord } from '../../context/ContextRecord'
import type { AgentRequestSpec } from '../../request/AgentRequestSpec'
import { MESSAGE_SOURCE } from '@shared/messages/messageSources'

vi.mock('@main/request', () => ({ unifiedChatRequest: vi.fn() }))
vi.mock('@main/logging/LogService', () => ({
  createLogger: (): { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> } => ({
    info: vi.fn(),
    warn: vi.fn()
  })
}))

const spec: AgentRequestSpec = {
  adapterPluginId: 'test',
  apiKey: '',
  baseUrl: '',
  model: 'unknown',
  contextWindowTokens: 2_000,
  contextCompression: false
}
const user = (text: string, id = text, source?: string): ContextRecord => ({
  kind: 'user',
  recordId: id,
  timestamp: 1,
  source,
  content: [{ type: 'input_text', text }]
})
const assistant = (id: string, calls: IToolCall[] = [], text = ''): ContextRecord => ({
  kind: 'assistant_step',
  recordId: id,
  timestamp: 2,
  step: {
    status: 'completed',
    stepId: id,
    stepIndex: 0,
    startedAt: 1,
    completedAt: 2,
    content: text,
    toolCalls: calls
  }
})
const call = (id: string): IToolCall => ({
  id,
  type: 'function',
  function: { name: 'exec', arguments: '{}' }
})
const result = (
  id: string,
  step = 'step',
  text = 'stable tool evidence'
): ContextToolResultRecord => ({
  kind: 'tool_result',
  recordId: id,
  timestamp: 3,
  stepId: step,
  toolCallId: id,
  toolCallIndex: 0,
  toolName: 'exec',
  status: 'success',
  content: 'RAW',
  modelContent: text
})
const history = (size = 3_000): ContextRecord[] => [
  user('old goal'),
  assistant('old', [], 'evidence line\n'.repeat(size)),
  user('current goal')
]
const manager = (
  records: ContextRecord[],
  request = spec,
  options: ContextManagerOptions & {
    measureRequest?: (input: IUnifiedRequest) => Promise<Record<string, unknown>>
  } = {}
): ContextManager => new ContextManager(records, request, { id: 'run', timestamp: 1 }, {
  ...options,
  prepareRequest: options.measureRequest && (async (input): Promise<PreparedUnifiedRequest> => {
    const body = await options.measureRequest!(input)
    return { request: input, adapter: {} as PreparedUnifiedRequest['adapter'], body, serializedBody: JSON.stringify(body) }
  })
})

describe('ContextManager', () => {
  it('measures an in-budget request once and preserves its full history', async () => {
    const records = [user('old'), assistant('reply', [], 'answer'), user('current')]
    const measureRequest = vi.fn(async (request: IUnifiedRequest) => ({ messages: request.messages }))
    const context = manager(records, spec, { measureRequest })
    const { request, prepared } = await context.prepare()
    expect(measureRequest).toHaveBeenCalledTimes(1)
    expect(request.messages).toHaveLength(3)
    expect(prepared?.request).toBe(request)
    expect(prepared?.serializedBody).toBe(JSON.stringify({ messages: request.messages }))
    expect(context.snapshot().records).toEqual(records)
  })

  it('bounds provider measurements while trimming many complete historical groups', async () => {
    const records = Array.from({ length: 128 }, (_, i) => [
      user(`old goal ${i}`), assistant(`old-${i}`, [], 'evidence line\n'.repeat(20))
    ]).flat()
    records.push(user('current goal'))
    const measureRequest = vi.fn(async (request: IUnifiedRequest) => ({ messages: request.messages }))
    const context = manager(records, spec, { measureRequest })
    const { request, prepared } = await context.prepare()
    expect(prepared?.serializedBody).toBe(JSON.stringify({ messages: request.messages }))
    expect(measureRequest.mock.calls.length).toBeLessThanOrEqual(15)
    expect(JSON.stringify(request.messages)).toContain('current goal')
    expect(JSON.stringify(request.messages)).toContain('evidence line')
    expect(context.snapshot().records).toEqual(records)
    const tokenizer = new RequestTokenizer(spec.model)
    const body = { messages: request.messages }
    expect(tokenizer.countValue(body)).toBeLessThanOrEqual(
      resolveContextBudget(spec.contextWindowTokens, body, tokenizer.estimated).input
    )
  })

  it('regression: million-token model accepts a short follow-up after a large aggregated historical tool group', async () => {
    const calls = Array.from({ length: 11 }, (_, i) => call(`c${i}`))
    const records = [
      user('previous goal'),
      assistant('historical', calls),
      ...calls.map((c) => result(c.id, 'historical', 'evidence\n'.repeat(350))),
      user('short follow-up')
    ]
    const requestSpec = {
      ...spec,
      contextWindowTokens: 1_000_000,
      systemPrompt: 'policy\n'.repeat(6_000),
      tools: [{ description: 'tool definition\n'.repeat(6_000) }]
    }
    const { request } = await manager(records, requestSpec).prepare()
    expect(JSON.stringify(request).length).toBeGreaterThan(128_000)
    expect(request.messages.filter((message) => message.role === 'tool')).toHaveLength(11)
    expect(JSON.stringify(request.messages)).toContain('short follow-up')
  })

  it('omits complete historical batches without rewriting records or mutating caller arrays', async () => {
    const records = [
      user('old goal'),
      assistant('old', [call('old-call')]),
      result('old-call', 'old', 'old evidence\n'.repeat(3_000)),
      user('current goal')
    ]
    const before = JSON.stringify(records)
    const context = manager(records)
    const { request } = await context.prepare()
    expect(request.messages.some((message) => message.role === 'tool')).toBe(false)
    expect(
      request.messages.some((message) => message.role === 'assistant' && message.toolCalls?.length)
    ).toBe(false)
    expect(JSON.stringify(request.messages)).toContain('current goal')
    expect(JSON.stringify(request.messages)).toContain('Earlier context was omitted')
    expect(JSON.stringify(records)).toBe(before)
    expect(context.snapshot().records).toEqual(records)
  })

  it('compresses once, reuses the run-local summary and protects tools plus steering byte-for-byte', async () => {
    const compress = vi.fn().mockResolvedValue('old facts summarized')
    const context = manager(history(), { ...spec, contextCompression: true }, { compress })
    context.append(
      [
        assistant('step', [call('a'), call('b')]),
        result('a'),
        { ...result('b'), status: 'denied' },
        user('steering goal')
      ],
      5
    )
    const { request } = await context.prepare()
    expect(compress).toHaveBeenCalledTimes(1)
    expect(
      request.messages
        .filter((message) => message.role === 'tool')
        .map((message) => message.content)
    ).toEqual(['stable tool evidence', 'stable tool evidence'])
    expect(JSON.stringify(request.messages)).toContain('current goal')
    expect(JSON.stringify(request.messages)).toContain('steering goal')
    expect(JSON.stringify(request.messages)).toContain('old facts summarized')
    await context.prepare()
    expect(compress).toHaveBeenCalledTimes(1)
  })

  it('accepts a merged summary smaller than previous summary plus newly removed history', async () => {
    const previous = 'prior fact\n'.repeat(100)
    const merged = 'merged fact\n'.repeat(60)
    const compress = vi.fn().mockResolvedValueOnce(previous).mockResolvedValueOnce(merged)
    let output = 400
    const context = manager(history(), { ...spec, contextCompression: true }, {
      compress,
      measureRequest: async (request: IUnifiedRequest) => ({
        messages: request.messages, max_output_tokens: output
      })
    })
    await context.prepare()
    context.append([assistant('recent', [], 'recent fact\n'.repeat(30))], 4)
    output = 1_350
    const { request } = await context.prepare()
    expect(compress).toHaveBeenCalledTimes(2)
    expect(compress.mock.calls[1][0].previousSummary).toBe(previous.trim())
    expect(JSON.stringify(request.messages)).toContain('merged fact')
  })

  it('drops an earlier summary when the remaining budget cannot hold it', async () => {
    const compress = vi.fn().mockResolvedValueOnce('earlier reliable facts\n'.repeat(60))
      .mockRejectedValueOnce(new Error('offline'))
    let output = 400
    const context = manager(history(), { ...spec, contextCompression: true }, {
      compress,
      measureRequest: async (request: IUnifiedRequest) => ({ messages: request.messages, max_output_tokens: output })
    })
    await context.prepare()
    context.append([assistant('recent', [], 'new evidence\n'.repeat(3_000))], 4)
    output = 1_600
    const { request } = await context.prepare()
    expect(JSON.stringify(request.messages)).not.toContain('earlier reliable facts')
    expect(JSON.stringify(request.messages)).toContain('current goal')
    expect(context.snapshot().records).toHaveLength(4)
  })

  it.each(['failure', 'empty', 'oversized'])('preserves an earlier summary after a %s merge', async (mode) => {
    const compress = vi.fn().mockResolvedValueOnce('earlier reliable facts')
    if (mode === 'failure') compress.mockRejectedValueOnce(new Error('offline'))
    else compress.mockResolvedValueOnce(mode === 'empty' ? '' : 'too large\n'.repeat(3_000))
    const context = manager(history(), { ...spec, contextCompression: true }, { compress })
    await context.prepare()
    context.append([assistant('recent', [], 'new evidence\n'.repeat(3_000))], 4)
    const { request } = await context.prepare()
    expect(compress).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(request.messages)).toContain('earlier reliable facts')
    expect(JSON.stringify(request.messages)).toContain('Earlier context was omitted')
    const { request: next } = await context.prepare()
    expect(JSON.stringify(next.messages)).toContain('earlier reliable facts')
    expect(JSON.stringify(next.messages)).toContain('Earlier context was omitted')
    expect(compress).toHaveBeenCalledTimes(2)
    expect(context.snapshot().records).toHaveLength(4)
  })

  it.each(['failure', 'empty', 'oversized'])(
    'sends required input when compression returns %s',
    async (mode) => {
      const compress =
        mode === 'failure'
          ? vi.fn().mockRejectedValue(new Error('failed'))
          : vi.fn().mockResolvedValue(mode === 'empty' ? '' : 'oversized summary\n'.repeat(3_000))
      const { request } = await manager(
        history(),
        { ...spec, contextCompression: true },
        { compress }
      ).prepare()
      expect(JSON.stringify(request.messages)).toContain('current goal')
      expect(JSON.stringify(request.messages)).toContain('Earlier context was omitted')
      expect(compress).toHaveBeenCalledTimes(1)
    }
  )

  it('stops on cancellation during compaction without dispatching a fallback', async () => {
    const controller = new AbortController()
    const compress = vi.fn(async () => {
      controller.abort()
      return 'summary'
    })
    await expect(
      manager(history(), { ...spec, contextCompression: true }, { compress }).prepare(
        controller.signal
      )
    ).rejects.toThrow()
    expect(compress).toHaveBeenCalledTimes(1)
  })

  it('requires every pending tool result and retains a failed batch for terminal inspection', async () => {
    const context = manager([user('goal')])
    context.append([assistant('step', [call('a'), call('b')]), result('a')], 3)
    await expect(context.prepare()).rejects.toThrow('exactly one result')
    expect(context.snapshot().records).toHaveLength(3)
  })

  it('rejects mandatory overflow, then releases a consumed batch after successful continuation', async () => {
    const context = manager([user('goal')])
    context.append(
      [assistant('step', [call('a')]), result('a', 'step', 'huge evidence\n'.repeat(3_000))],
      3
    )
    await expect(context.prepare()).rejects.toThrow('Required context exceeds')
    context.append([assistant('consumed', [], 'evidence understood'), user('continue')], 4)
    const { request } = await context.prepare()
    expect(JSON.stringify(request.messages)).toContain('goal')
    expect(JSON.stringify(request.messages)).toContain('continue')
    expect(request.messages.filter((message) => message.role === 'tool')).toHaveLength(0)
  })

  it('uses effective provider body output limits and protects current dynamic context', async () => {
    const measureRequest = vi.fn(async (request: IUnifiedRequest) => ({
      messages: request.messages,
      system: request.systemPrompt,
      max_output_tokens: 1_500
    }))
    await expect(
      manager(
        [
          user('required\n'.repeat(200)),
          user('skill rules', 'skills', MESSAGE_SOURCE.SKILLS_CONTEXT)
        ],
        spec,
        { measureRequest }
      ).prepare()
    ).rejects.toThrow('outputReserve=1500')
    expect(measureRequest).toHaveBeenCalled()
  })

  it('appends a prefix-cache-friendly user watermark message on threshold crossings when subagent tool is available', async () => {
    const subagentSpec: AgentRequestSpec = {
      ...spec,
      systemPrompt: 'stable system prompt',
      tools: [{ type: 'function', function: { name: 'subagent' } }]
    }
    // ~73% of 1,500-token input budget (2,000 window - 500 reserve)
    const context = manager([user('context filler '.repeat(550))], subagentSpec)
    const first = await context.prepare()
    expect(first.request.systemPrompt).toBe('stable system prompt')
    expect(first.request.messages).toHaveLength(2)
    expect(first.request.messages[1].role).toBe('user')
    const firstWatermark = JSON.stringify(first.request.messages[1])
    expect(firstWatermark).toContain('<context_watermark>')
    expect(firstWatermark).toContain('subagent')

    // Calling prepare() again in the same tier does not duplicate the watermark message.
    const second = await context.prepare()
    expect(second.request.messages).toHaveLength(2)
  })

  it('omits context watermark user messages when the subagent tool is unavailable', async () => {
    const context = manager([user('context filler '.repeat(350))], {
      ...spec,
      systemPrompt: 'stable system prompt'
    })
    const { request } = await context.prepare()
    expect(request.messages).toHaveLength(1)
    expect(JSON.stringify(request.messages)).not.toContain('<context_watermark>')
  })
})
