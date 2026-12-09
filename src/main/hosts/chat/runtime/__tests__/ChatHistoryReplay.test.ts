import { describe, expect, it, vi } from 'vitest'
import type {
  AgentEvent,
  AgentStep,
  ContextRecord,
  ToolResultFact
} from '@main/agent/contracts/HostRuntimeContracts'
import { HostRenderEventMapper } from '@main/hosts/shared/render'
import { toMessageEntity, toMessageInsertRow } from '@main/db/mappers/MessageMapper'
import { projectContextRequest } from '@main/agent/runtime/context/ContextRequest'
import { DefaultExecutableRequestAdapter } from '@main/agent/runtime/model/ExecutableRequestAdapter'
import { OpenAIAdapter } from '@main/request/adapters/openai/OpenAIAdapter'
import { ChatRenderResponder } from '../ChatRenderResponder'
import { mapChatContext } from '../ChatContextMapper'
import { buildContextMessages } from '../../preparation/request/buildContextMessages'
import type { ChatStepStore } from '../../persistence/ChatStepStore'
import type { RunEventEmitter } from '@main/agent/contracts'

vi.mock('@main/db/chat', () => ({ chatDb: {} }))
vi.mock('@main/db/config', () => ({ configDb: {} }))
vi.mock('@main/request', () => ({ unifiedChatRequest: vi.fn() }))
vi.mock('@main/logging/LogService', () => ({
  createLogger: vi.fn(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
}))

const call = (id: string, index = 0): IToolCall => ({
  id, index, type: 'function', function: { name: 'read', arguments: '{ "path": "file.txt" }' }
})

type CompletedStep = Extract<AgentStep, { status: 'completed' }>

const step = (id: string, content: string, toolCalls: IToolCall[], reasoning = ''): CompletedStep => ({
  status: 'completed', stepId: id, stepIndex: 0, startedAt: 1, completedAt: 2,
  content, reasoning, toolCalls, finishReason: toolCalls.length ? 'tool_calls' : 'stop'
})

const createHarness = (): {
  complete(step: CompletedStep): Promise<void>
  result(step: AgentStep, toolCall: IToolCall): Promise<void>
  appendRuntimeResults(step: AgentStep): void
  dispatch(event: AgentEvent): Promise<void>
  reload(): MessageEntity[]
  records(history: MessageEntity[]): ContextRecord[]
  runtimeRecords: ContextRecord[]
  providerMessages(records: ContextRecord[], thinking: boolean): BaseChatMessage[]
} => {
  let nextId = 1
  const persisted = new Map<number, ReturnType<typeof toMessageInsertRow>>()
  const save = (entity: MessageEntity): MessageEntity => {
    entity.id ??= nextId++
    persisted.set(entity.id, toMessageInsertRow(entity))
    return entity
  }
  const messages: MessageEntity[] = [save({
    body: { role: 'user', content: 'inspect files', segments: [], requestContextSnapshot: 'original context' }
  })]
  const store = {
    persistAssistantMessage: save,
    persistToolResultMessage: (body: ChatMessage) => save({ body }),
    persistSteeringUserMessage: ({ text }: { text: string }) => save({
      body: { role: 'user', content: text, segments: [] }
    })
  } as unknown as ChatStepStore
  const responder = new ChatRenderResponder(
    { emit: vi.fn() } as unknown as RunEventEmitter, messages,
    { body: { role: 'assistant', content: '', segments: [] } }, store
  )
  const mapper = new HostRenderEventMapper()
  const dispatch = async (event: AgentEvent): Promise<void> => {
    for (const hostEvent of mapper.map(event)) await responder.handle(hostEvent)
  }
  const reload = (): MessageEntity[] => [...persisted].map(([id, row]) => toMessageEntity({ id, ...row }))
  const records = (history: MessageEntity[]): ContextRecord[] => {
    let identity = 0
    return mapChatContext({
      messages: buildContextMessages({ messages: history, contexts: [] }), now: 100,
      loopIdentityProvider: {
        nextStepId: () => `step-${++identity}`,
        nextTranscriptRecordId: () => `record-${++identity}`,
        nextToolBatchId: () => `batch-${++identity}`
      }
    })
  }
  const runtimeRecords = records(messages)
  const complete = async (completed: CompletedStep): Promise<void> => {
    await dispatch({ type: 'step.completed', timestamp: 2, step: completed })
    runtimeRecords.push({ kind: 'assistant_step', recordId: completed.stepId, timestamp: 2, step: completed })
  }
  const result = async (completed: AgentStep, toolCall: IToolCall): Promise<void> => {
    const fact: ToolResultFact = {
      status: 'success', stepId: completed.stepId, toolCallId: toolCall.id,
      toolCallIndex: toolCall.index ?? 0, toolName: toolCall.function.name,
      content: `display ${toolCall.id}`, modelContent: `literal result ${toolCall.id}\n  whitespace  `,
      modelContentKind: 'text'
    }
    await dispatch({ type: 'tool.execution_progress', phase: 'completed', timestamp: 3, result: fact })
  }
  const appendRuntimeResults = (completed: AgentStep): void => {
    for (const toolCall of completed.toolCalls) runtimeRecords.push({
      kind: 'tool_result', recordId: toolCall.id, timestamp: 3,
      status: 'success', stepId: completed.stepId, toolCallId: toolCall.id,
      toolCallIndex: toolCall.index ?? 0, toolName: toolCall.function.name,
      content: `display ${toolCall.id}`, modelContent: `literal result ${toolCall.id}\n  whitespace  `,
      modelContentKind: 'text'
    })
  }
  const providerMessages = (input: ContextRecord[], thinking: boolean): BaseChatMessage[] => {
    const request = projectContextRequest({ records: input, requestSpec: {
      adapterPluginId: 'openai-chat-compatible-adapter', baseUrl: 'https://example.invalid',
      apiKey: 'test-key', model: 'test-model', options: { thinking: { enabled: thinking, effort: 'high' } }
    } })
    return new OpenAIAdapter().buildRequest(new DefaultExecutableRequestAdapter().adapt(request)).messages
  }
  return {
    complete, result, appendRuntimeResults, dispatch, reload, records, runtimeRecords, providerMessages
  }
}

describe('Chat assistant/tool history replay', () => {
  it.each([false, true])('preserves every provider message across reload with thinking=%s', async (thinking) => {
    const h = createHarness()
    const first = step('first', 'Inspecting files.', [call('a'), call('b', 1)], 'first reasoning\n')
    const second = step('second', '', [call('c')], 'second reasoning')
    const final = step('final', 'Final answer.', [], 'final reasoning')
    for (const completed of [first, second, final]) {
      await h.complete(completed)
      // Persistence follows completion order; the model transcript follows call order.
      for (const toolCall of [...completed.toolCalls].reverse()) await h.result(completed, toolCall)
      h.appendRuntimeResults(completed)
      expect(h.providerMessages(h.records(h.reload()), thinking))
        .toEqual(h.providerMessages(h.runtimeRecords, thinking))
    }
    const nextTurn: MessageEntity = { body: { role: 'user', content: 'next question', segments: [] } }
    const replay = h.providerMessages(h.records([...h.reload(), nextTurn]), thinking)
    const original = h.providerMessages(h.runtimeRecords, thinking)
    expect(replay.slice(0, original.length)).toEqual(original)
    expect(replay.at(-1)).toEqual({ role: 'user', content: 'next question' })
    expect(replay.map(message => message.role)).toEqual([
      'user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'assistant', 'user'
    ])
    expect(h.reload().filter(message => message.body.role === 'assistant')).toHaveLength(1)
  })

  it('preserves literal assistant whitespace instead of the display fold', async () => {
    const h = createHarness()
    await h.complete(step('first', '  Literal answer.\n\n', [], '\n reasoning  '))
    expect(h.providerMessages(h.records(h.reload()), true))
      .toEqual(h.providerMessages(h.runtimeRecords, true))
  })

  it('keeps completed steps through failure and discards incomplete retry drafts', async () => {
    const h = createHarness()
    const first = step('first', 'Checking.', [call('a')])
    await h.complete(first)
    await h.result(first, first.toolCalls[0])
    h.appendRuntimeResults(first)
    for (const code of ['INCOMPLETE_MODEL_RESPONSE', 'NETWORK_ERROR']) {
      await h.dispatch({ type: 'step.failed', timestamp: 4, step: {
        ...step('failed', 'partial unsent answer', []), status: 'failed', failure: { code, message: 'failed' }
      } })
      expect(h.providerMessages(h.records(h.reload()), true))
        .toEqual(h.providerMessages(h.runtimeRecords, true))
    }
    await h.dispatch({ type: 'step.aborted', timestamp: 5, step: {
      ...step('aborted', 'cancelled draft', []), status: 'aborted', abortReason: 'user_cancelled'
    } })
    expect(h.providerMessages(h.records(h.reload()), true))
      .toEqual(h.providerMessages(h.runtimeRecords, true))
  })

  it('starts separate replay steps after a steering message', async () => {
    const h = createHarness()
    await h.complete(step('first', 'First answer', []))
    await h.dispatch({ type: 'steering.consumed', timestamp: 4, message: {
      queueItemId: 'steer-1', text: 'focus here', imageUrls: [],
      content: [{ type: 'input_text', text: 'focus here' }]
    } })
    h.runtimeRecords.push({ kind: 'user', recordId: 'steer-1', timestamp: 4,
      content: [{ type: 'input_text', text: 'focus here' }] })
    await h.complete(step('second', 'Guided answer', []))
    expect(h.providerMessages(h.records(h.reload()), true))
      .toEqual(h.providerMessages(h.runtimeRecords, true))
  })
})
