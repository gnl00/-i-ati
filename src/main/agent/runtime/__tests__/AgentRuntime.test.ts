import { describe, expect, it, vi } from 'vitest'
import { DefaultLoopInputBootstrapper } from '../host/bootstrap/LoopInputBootstrapper'
import { DefaultAgentLoop } from '../loop/AgentLoop'
import { DefaultAgentLoopDependenciesFactory } from '../AgentLoopDependenciesFactory'
import { DefaultAgentRuntime } from '../AgentRuntime'
import { createDefaultRuntimeInfrastructure } from '../RuntimeInfrastructure'
import type { AgentRequestSpecSource, LoopRunDescriptorSource } from '../AgentRuntimeContext'
import type { ModelResponseChunk } from '../model/ModelResponseChunk'
import type { ModelStreamExecutor } from '../model/ModelStreamExecutor'
import type { ToolExecutorDispatcher } from '../tools/ToolExecutorDispatcher'
import type { AgentEventEmitter } from '../events/AgentEventEmitter'

vi.mock('electron', () => ({
  app: {
    isReady: () => false,
    getPath: () => '/tmp'
  },
  BrowserWindow: class {},
  shell: {
    openExternal: vi.fn()
  },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn()
  },
  session: {}
}))

vi.mock('@main/main-window', () => ({
  mainWindow: {
    webContents: {
      send: vi.fn()
    }
  },
  getMainWindow: vi.fn(() => null)
}))

vi.mock('@main/logging/LogService', () => ({
  createLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}))

const createAsyncStream = async function* (
  chunks: ModelResponseChunk[]
): AsyncGenerator<ModelResponseChunk, void, unknown> {
  for (const chunk of chunks) {
    yield chunk
  }
}

const requestSpecSource: AgentRequestSpecSource = {
  resolve: async () => ({
    adapterPluginId: 'test-adapter',
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: 'test-model',
    stream: true
  })
}

const runDescriptorSource: LoopRunDescriptorSource = {
  create: async () => ({
    runId: 'run-1'
  })
}

const createTestAgentEventEmitter = (): AgentEventEmitter => ({
  emitStepStarted: vi.fn(async () => undefined),
  emitStepDelta: vi.fn(async () => undefined),
  emitStepCompleted: vi.fn(async () => undefined),
  emitStepFailed: vi.fn(async () => undefined),
  emitStepAborted: vi.fn(async () => undefined),
  emitToolAwaitingConfirmation: vi.fn(async () => undefined),
  emitToolConfirmationDenied: vi.fn(async () => undefined),
  emitToolExecutionStarted: vi.fn(async () => undefined),
  emitToolExecutionOutput: vi.fn(async () => undefined),
  emitToolExecutionCompleted: vi.fn(async () => undefined),
  emitToolExecutionFailed: vi.fn(async () => undefined),
  emitToolExecutionAborted: vi.fn(async () => undefined),
  emitLoopCompleted: vi.fn(async () => undefined),
  emitLoopFailed: vi.fn(async () => undefined),
  emitLoopAborted: vi.fn(async () => undefined),
  emitSteeringConsumed: vi.fn(async () => undefined)
})

describe('DefaultAgentRuntime', () => {
  it('preserves long streamed output and earlier event snapshots', async () => {
    const emitter = createTestAgentEventEmitter()
    const chunks: ModelResponseChunk[] = Array.from({ length: 4096 }, () => ({
      kind: 'delta', content: 'x', reasoning: 'y'
    }))
    chunks.push({ kind: 'delta', finishReason: 'stop' })
    const runtime = new DefaultAgentRuntime({
      requestSpecSource, runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor: { execute: async (): Promise<ReturnType<typeof createAsyncStream>> => createAsyncStream(chunks) },
        agentEventEmitter: emitter
      })
    })
    const result = await runtime.run({
      hostRequest: { hostType: 'test', hostRequestId: 'long', submittedAt: 1,
        userContent: [{ type: 'input_text', text: 'hello' }] }
    })
    expect(result.finalStep?.content).toBe('x'.repeat(4096))
    expect(result.finalStep?.reasoning).toBe('y'.repeat(4096))
    const events = vi.mocked(emitter.emitStepDelta).mock.calls.map(([event]) => event)
    expect(events.find((event) => event.delta.type === 'content_delta')?.snapshot.content).toBe('x')
    expect(events.filter((event) => event.delta.type === 'content_delta')).toHaveLength(4096)
  })

  it('completes a single-step text response', async () => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () =>
        createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-1',
            model: 'test-model',
            content: 'Hello from runtime',
            finishReason: 'stop',
            usage: {
              promptTokens: 1,
              completionTokens: 2,
              totalTokens: 3
            }
          },
          {
            kind: 'final',
            responseId: 'resp-1',
            model: 'test-model'
          }
        ])
      )
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-1',
        submittedAt: Date.now(),
        userContent: [
          {
            type: 'input_text',
            text: 'hello'
          }
        ]
      }
    })

    expect(result.status).toBe('completed')
    if (result.status !== 'completed') {
      throw new Error('Expected completed result')
    }
    expect(result.finalStep.content).toBe('Hello from runtime')
    expect(result.transcript.records.map((record) => record.kind)).toEqual([
      'user',
      'assistant_step'
    ])
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(1)
  })

  it('consumes one steering message after a completed text step and continues the loop', async () => {
    const take = vi
      .fn()
      .mockReturnValueOnce({
        queueItemId: 'queue-1',
        text: 'focus on the second point',
        imageUrls: [],
        content: [{ type: 'input_text' as const, text: 'focus on the second point' }]
      })
      .mockReturnValue(undefined)
    const emitSteeringConsumed = vi.fn(async () => undefined)
    const acknowledge = vi.fn()
    let callCount = 0
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () => {
        callCount += 1
        return createAsyncStream([
          {
            kind: 'delta',
            responseId: `resp-${callCount}`,
            model: 'test-model',
            content: callCount === 1 ? 'First answer' : 'Guided answer',
            finishReason: 'stop'
          },
          {
            kind: 'final',
            responseId: `resp-${callCount}`,
            model: 'test-model'
          }
        ])
      })
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        steeringMessageSource: { take, acknowledge },
        agentEventEmitter: {
          emitStepStarted: vi.fn(async () => undefined),
          emitStepDelta: vi.fn(async () => undefined),
          emitStepCompleted: vi.fn(async () => undefined),
          emitStepFailed: vi.fn(async () => undefined),
          emitStepAborted: vi.fn(async () => undefined),
          emitToolAwaitingConfirmation: vi.fn(async () => undefined),
          emitToolConfirmationDenied: vi.fn(async () => undefined),
          emitToolExecutionStarted: vi.fn(async () => undefined),
          emitToolExecutionOutput: vi.fn(async () => undefined),
          emitToolExecutionCompleted: vi.fn(async () => undefined),
          emitToolExecutionFailed: vi.fn(async () => undefined),
          emitToolExecutionAborted: vi.fn(async () => undefined),
          emitLoopCompleted: vi.fn(async () => undefined),
          emitLoopFailed: vi.fn(async () => undefined),
          emitLoopAborted: vi.fn(async () => undefined),
          emitSteeringConsumed
        }
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-steer',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'hello' }]
      }
    })

    expect(result.status).toBe('completed')
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(2)
    expect(result.transcript.records.map((record) => record.kind)).toEqual([
      'user',
      'assistant_step',
      'user',
      'assistant_step'
    ])
    expect(emitSteeringConsumed).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ queueItemId: 'queue-1' })
      })
    )
    expect(acknowledge).toHaveBeenCalledWith('queue-1')
  })

  it('injects runtime notifications as hidden user records and continues the loop without emitting steering', async () => {
    const drain = vi
      .fn()
      .mockReturnValueOnce([
        {
          id: 'child-1:run-1:completed',
          source: 'subagent_notification',
          content: [{ type: 'input_text' as const, text: '<subagent_notification>\nSubagent completed.\n</subagent_notification>' }]
        }
      ])
      .mockReturnValue([])
    const emitSteeringConsumed = vi.fn(async () => undefined)
    let callCount = 0
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () => {
        callCount += 1
        return createAsyncStream([
          {
            kind: 'delta',
            responseId: `resp-notify-${callCount}`,
            model: 'test-model',
            content: callCount === 1 ? 'Waiting for work' : 'Integrated subagent result',
            finishReason: 'stop'
          },
          {
            kind: 'final',
            responseId: `resp-notify-${callCount}`,
            model: 'test-model'
          }
        ])
      })
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        runtimeNotificationSource: { drain },
        agentEventEmitter: {
          emitStepStarted: vi.fn(async () => undefined),
          emitStepDelta: vi.fn(async () => undefined),
          emitStepCompleted: vi.fn(async () => undefined),
          emitStepFailed: vi.fn(async () => undefined),
          emitStepAborted: vi.fn(async () => undefined),
          emitToolAwaitingConfirmation: vi.fn(async () => undefined),
          emitToolConfirmationDenied: vi.fn(async () => undefined),
          emitToolExecutionStarted: vi.fn(async () => undefined),
          emitToolExecutionOutput: vi.fn(async () => undefined),
          emitToolExecutionCompleted: vi.fn(async () => undefined),
          emitToolExecutionFailed: vi.fn(async () => undefined),
          emitToolExecutionAborted: vi.fn(async () => undefined),
          emitLoopCompleted: vi.fn(async () => undefined),
          emitLoopFailed: vi.fn(async () => undefined),
          emitLoopAborted: vi.fn(async () => undefined),
          emitSteeringConsumed
        }
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-notify',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'start' }]
      }
    })

    expect(result.status).toBe('completed')
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(2)
    expect(emitSteeringConsumed).not.toHaveBeenCalled()
    expect(result.transcript.records[2]).toMatchObject({
      kind: 'user',
      source: 'subagent_notification'
    })
  })

  it('leaves steering queued when a completed text step exhausts the loop budget', async () => {
    const take = vi.fn(() => ({
      queueItemId: 'queue-after-budget',
      text: 'guide the next step',
      imageUrls: [],
      content: [{ type: 'input_text' as const, text: 'guide the next step' }]
    }))
    const acknowledge = vi.fn()
    const emitSteeringConsumed = vi.fn(async () => undefined)
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () =>
        createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-budget-text',
            model: 'test-model',
            content: 'Current answer',
            finishReason: 'stop'
          },
          {
            kind: 'final',
            responseId: 'resp-budget-text',
            model: 'test-model'
          }
        ])
      )
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        steeringMessageSource: { take, acknowledge },
        agentEventEmitter: {
          emitStepStarted: vi.fn(async () => undefined),
          emitStepDelta: vi.fn(async () => undefined),
          emitStepCompleted: vi.fn(async () => undefined),
          emitStepFailed: vi.fn(async () => undefined),
          emitStepAborted: vi.fn(async () => undefined),
          emitToolAwaitingConfirmation: vi.fn(async () => undefined),
          emitToolConfirmationDenied: vi.fn(async () => undefined),
          emitToolExecutionStarted: vi.fn(async () => undefined),
          emitToolExecutionOutput: vi.fn(async () => undefined),
          emitToolExecutionCompleted: vi.fn(async () => undefined),
          emitToolExecutionFailed: vi.fn(async () => undefined),
          emitToolExecutionAborted: vi.fn(async () => undefined),
          emitLoopCompleted: vi.fn(async () => undefined),
          emitLoopFailed: vi.fn(async () => undefined),
          emitLoopAborted: vi.fn(async () => undefined),
          emitSteeringConsumed
        }
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-steer-budget-text',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'hello' }]
      },
      execution: {
        maxSteps: 1
      }
    })

    expect(result.status).toBe('completed')
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(1)
    expect(take).not.toHaveBeenCalled()
    expect(emitSteeringConsumed).not.toHaveBeenCalled()
    expect(acknowledge).not.toHaveBeenCalled()
  })

  it('consumes steering after the complete tool result batch', async () => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async ({ request }) => {
        if (request.messages.some((message) => message.role === 'tool')) {
          return createAsyncStream([
            {
              kind: 'delta',
              responseId: 'resp-2',
              model: 'test-model',
              content: 'Final answer after tool',
              finishReason: 'stop'
            },
            {
              kind: 'final',
              responseId: 'resp-2',
              model: 'test-model'
            }
          ])
        }

        return createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-1',
            model: 'test-model',
            reasoning: 'Need a tool first. ',
            toolCalls: [
              {
                argumentsMode: 'snapshot',
                toolCall: {
                  id: 'tool-1',
                  index: 0,
                  type: 'function',
                  function: {
                    name: 'sum',
                    arguments: '{"a":1,"b":1}'
                  }
                }
              }
            ],
            finishReason: 'tool_calls'
          },
          {
            kind: 'final',
            responseId: 'resp-1',
            model: 'test-model'
          }
        ])
      })
    }

    const toolExecutorDispatcher: ToolExecutorDispatcher = {
      dispatch: vi.fn(async (batch) => ({
        status: 'completed' as const,
        batchId: batch.batchId,
        stepId: batch.stepId,
        results: [
          {
            stepId: batch.stepId,
            toolCallId: 'tool-1',
            toolCallIndex: 0,
            toolName: 'sum',
            status: 'success' as const,
            content: {
              result: 2
            }
          }
        ]
      }))
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        toolExecutorDispatcher,
        steeringMessageSource: {
          take: vi
            .fn()
            .mockReturnValueOnce({
              queueItemId: 'queue-after-tool',
              text: 'use the result as guidance',
              imageUrls: [],
              content: [{ type: 'input_text', text: 'use the result as guidance' }]
            })
            .mockReturnValue(undefined),
          acknowledge: vi.fn()
        }
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-2',
        submittedAt: Date.now(),
        userContent: [
          {
            type: 'input_text',
            text: 'use a tool'
          }
        ]
      }
    })

    expect(result.status).toBe('completed')
    if (result.status !== 'completed') {
      throw new Error('Expected completed result')
    }
    expect(result.finalStep.content).toBe('Final answer after tool')
    expect(result.transcript.records.map((record) => record.kind)).toEqual([
      'user',
      'assistant_step',
      'tool_result',
      'user',
      'assistant_step'
    ])
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(2)
    const secondRequest = vi.mocked(modelStreamExecutor.execute).mock.calls[1]?.[0].request
    expect(secondRequest.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'assistant',
          reasoning: 'Need a tool first. ',
          toolCalls: expect.arrayContaining([
            expect.objectContaining({
              id: 'tool-1'
            })
          ])
        })
      ])
    )
    expect(toolExecutorDispatcher.dispatch).toHaveBeenCalledTimes(1)
  })

  it('retries a reasoning-only terminal response after tools without committing it', async () => {
    let postToolAttempt = 0
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async ({ request }) => {
        if (!request.messages.some((message) => message.role === 'tool')) {
          return createAsyncStream([
            {
              kind: 'delta',
              responseId: 'resp-tool',
              model: 'test-model',
              toolCalls: [
                {
                  argumentsMode: 'snapshot',
                  toolCall: {
                    id: 'tool-1',
                    index: 0,
                    type: 'function',
                    function: {
                      name: 'sum',
                      arguments: '{"a":1,"b":1}'
                    }
                  }
                }
              ],
              finishReason: 'tool_calls'
            },
            {
              kind: 'final',
              responseId: 'resp-tool',
              model: 'test-model'
            }
          ])
        }

        postToolAttempt += 1
        if (postToolAttempt === 1) {
          return createAsyncStream([
            {
              kind: 'delta',
              responseId: 'resp-incomplete',
              model: 'test-model',
              reasoning: 'I will now summarize the result.'
            },
            {
              kind: 'final',
              responseId: 'resp-incomplete',
              model: 'test-model'
            }
          ])
        }

        return createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-recovered',
            model: 'test-model',
            content: 'The result is 2.',
            finishReason: 'stop'
          },
          {
            kind: 'final',
            responseId: 'resp-recovered',
            model: 'test-model'
          }
        ])
      })
    }
    const toolExecutorDispatcher: ToolExecutorDispatcher = {
      dispatch: vi.fn(async (batch) => ({
        status: 'completed' as const,
        batchId: batch.batchId,
        stepId: batch.stepId,
        results: [
          {
            stepId: batch.stepId,
            toolCallId: 'tool-1',
            toolCallIndex: 0,
            toolName: 'sum',
            status: 'success' as const,
            content: { result: 2 }
          }
        ]
      }))
    }
    const agentEventEmitter = createTestAgentEventEmitter()
    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        toolExecutorDispatcher,
        agentEventEmitter
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-incomplete-after-tool',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'use a tool' }]
      }
    })

    expect(result.status).toBe('completed')
    if (result.status !== 'completed') {
      throw new Error('Expected completed result')
    }
    expect(result.finalStep.content).toBe('The result is 2.')
    expect(result.transcript.records.map((record) => record.kind)).toEqual([
      'user',
      'assistant_step',
      'tool_result',
      'assistant_step'
    ])
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(3)
    expect(vi.mocked(modelStreamExecutor.execute).mock.calls[1]?.[0].request.messages).toEqual(
      vi.mocked(modelStreamExecutor.execute).mock.calls[2]?.[0].request.messages
    )
    expect(toolExecutorDispatcher.dispatch).toHaveBeenCalledTimes(1)
    expect(agentEventEmitter.emitStepCompleted).toHaveBeenCalledTimes(2)
    expect(agentEventEmitter.emitLoopCompleted).toHaveBeenCalledTimes(1)
    expect(agentEventEmitter.emitLoopFailed).not.toHaveBeenCalled()
  })

  it('fails with a searchable error after the bounded empty-response recovery', async () => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () =>
        createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-incomplete',
            model: 'test-model',
            reasoning: 'I will answer shortly.',
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }
          },
          {
            kind: 'final',
            responseId: 'resp-incomplete',
            model: 'test-model'
          }
        ])
      )
    }
    const agentEventEmitter = createTestAgentEventEmitter()
    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        agentEventEmitter
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-incomplete',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'answer me' }]
      }
    })

    expect(result.usage).toEqual({ promptTokens: 20, completionTokens: 10, totalTokens: 30 })
    expect(agentEventEmitter.emitStepFailed).toHaveBeenCalledTimes(2)
    expect(vi.mocked(agentEventEmitter.emitStepStarted).mock.calls.map(([event]) => event.stepIndex)).toEqual([0, 1])
    expect(result.status).toBe('failed')
    if (result.status !== 'failed') {
      throw new Error('Expected failed result')
    }
    expect(result.failure).toEqual(
      expect.objectContaining({
        name: 'IncompleteModelResponseError',
        code: 'INCOMPLETE_MODEL_RESPONSE',
        message:
          'Model stream ended without user-visible content (finishReason=missing, reasoningCharacters=22) after 1 recovery attempt(s).'
      })
    )
    expect(result.transcript.records.map((record) => record.kind)).toEqual(['user'])
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(2)
    expect(agentEventEmitter.emitStepCompleted).not.toHaveBeenCalled()
    expect(agentEventEmitter.emitLoopCompleted).not.toHaveBeenCalled()
    expect(agentEventEmitter.emitLoopFailed).toHaveBeenCalledTimes(1)
  })

  it('does not retry an empty response beyond maxSteps', async () => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () =>
        createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-incomplete',
            model: 'test-model',
            reasoning: 'I will answer shortly.',
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }
          },
          {
            kind: 'final',
            responseId: 'resp-incomplete',
            model: 'test-model'
          }
        ])
      )
    }
    const agentEventEmitter = createTestAgentEventEmitter()
    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        agentEventEmitter
      })
    })

    const result = await runtime.run({
      execution: { maxSteps: 1 },
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-incomplete',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'answer me' }]
      }
    })

    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 })
    expect(agentEventEmitter.emitStepFailed).toHaveBeenCalledTimes(1)
    expect(vi.mocked(agentEventEmitter.emitStepStarted).mock.calls.map(([event]) => event.stepIndex)).toEqual([0])
    expect(result.status).toBe('failed')
    if (result.status !== 'failed') {
      throw new Error('Expected failed result')
    }
    expect(result.failure).toEqual(
      expect.objectContaining({
        name: 'IncompleteModelResponseError',
        code: 'INCOMPLETE_MODEL_RESPONSE',
        message:
          'Model stream ended without user-visible content (finishReason=missing, reasoningCharacters=22) after 0 recovery attempt(s).'
      })
    )
    expect(result.transcript.records.map((record) => record.kind)).toEqual(['user'])
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(1)
    expect(agentEventEmitter.emitStepCompleted).not.toHaveBeenCalled()
    expect(agentEventEmitter.emitLoopCompleted).not.toHaveBeenCalled()
    expect(agentEventEmitter.emitLoopFailed).toHaveBeenCalledTimes(1)
  })

  it('leaves steering queued after tools when the next step reaches the hard limit', async () => {
    const take = vi.fn(() => ({
      queueItemId: 'queue-after-tool-budget',
      text: 'guide the next step',
      imageUrls: [],
      content: [{ type: 'input_text' as const, text: 'guide the next step' }]
    }))
    const acknowledge = vi.fn()
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () =>
        createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-budget-tool',
            model: 'test-model',
            toolCalls: [
              {
                argumentsMode: 'snapshot',
                toolCall: {
                  id: 'tool-budget',
                  index: 0,
                  type: 'function',
                  function: {
                    name: 'sum',
                    arguments: '{"a":1,"b":1}'
                  }
                }
              }
            ],
            finishReason: 'tool_calls'
          },
          {
            kind: 'final',
            responseId: 'resp-budget-tool',
            model: 'test-model'
          }
        ])
      )
    }
    const toolExecutorDispatcher: ToolExecutorDispatcher = {
      dispatch: vi.fn(async (batch) => ({
        status: 'completed' as const,
        batchId: batch.batchId,
        stepId: batch.stepId,
        results: [
          {
            stepId: batch.stepId,
            toolCallId: 'tool-budget',
            toolCallIndex: 0,
            toolName: 'sum',
            status: 'success' as const,
            content: { result: 2 }
          }
        ]
      }))
    }
    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        toolExecutorDispatcher,
        steeringMessageSource: { take, acknowledge }
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-steer-budget-tool',
        submittedAt: Date.now(),
        userContent: [{ type: 'input_text', text: 'use a tool' }]
      },
      execution: {
        maxSteps: 1
      }
    })

    expect(result.status).toBe('failed')
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(1)
    expect(toolExecutorDispatcher.dispatch).toHaveBeenCalledTimes(1)
    expect(take).not.toHaveBeenCalled()
    expect(acknowledge).not.toHaveBeenCalled()
  })

  it('executes tool batch with the final step tool-call snapshot when a later snapshot corrects earlier ready args', async () => {
    let nextTimestamp = 0
    const runtimeInfrastructure = {
      ...createDefaultRuntimeInfrastructure(),
      runtimeClock: {
        now: vi.fn(() => {
          nextTimestamp += 100
          return nextTimestamp
        })
      }
    }

    const toolExecutorDispatcher: ToolExecutorDispatcher = {
      dispatch: vi.fn(async (batch) => {
        expect(batch.calls).toEqual([
          expect.objectContaining({
            toolCallId: 'tool-1',
            name: 'memory_retrieval',
            arguments: '{"query":"new"}',
            startedAt: 400
          })
        ])

        return {
          status: 'completed' as const,
          batchId: batch.batchId,
          stepId: batch.stepId,
          results: [
            {
              stepId: batch.stepId,
              toolCallId: 'tool-1',
              toolCallIndex: 0,
              toolName: 'memory_retrieval',
              status: 'success' as const,
              content: {
                memories: []
              }
            }
          ]
        }
      })
    }

    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async ({ request }) => {
        if (request.messages.some((message) => message.role === 'tool')) {
          return createAsyncStream([
            {
              kind: 'delta',
              responseId: 'resp-2',
              model: 'test-model',
              content: 'done',
              finishReason: 'stop'
            },
            {
              kind: 'final',
              responseId: 'resp-2',
              model: 'test-model'
            }
          ])
        }

        return createAsyncStream([
          {
            kind: 'delta',
            toolCalls: [
              {
                argumentsMode: 'delta',
                toolCall: {
                  id: 'tool-1',
                  index: 0,
                  type: 'function',
                  function: {
                    name: 'memory_retrieval',
                    arguments: ''
                  }
                }
              }
            ]
          },
          {
            kind: 'delta',
            toolCalls: [
              {
                argumentsMode: 'delta',
                toolCall: {
                  id: 'tool-1',
                  index: 0,
                  type: 'function',
                  function: {
                    name: '',
                    arguments: '{"query":"old"}'
                  }
                }
              }
            ]
          },
          {
            kind: 'delta',
            toolCalls: [
              {
                argumentsMode: 'snapshot',
                toolCall: {
                  id: 'tool-1',
                  index: 0,
                  type: 'function',
                  function: {
                    name: 'memory_retrieval',
                    arguments: '{"query":"new"}'
                  }
                }
              }
            ],
            finishReason: 'tool_calls'
          },
          {
            kind: 'final'
          }
        ])
      })
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure,
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        toolExecutorDispatcher
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-2b',
        submittedAt: Date.now(),
        userContent: [
          {
            type: 'input_text',
            text: 'use corrected tool args'
          }
        ]
      }
    })

    expect(result.status).toBe('completed')
    expect(toolExecutorDispatcher.dispatch).toHaveBeenCalledTimes(1)
  })

  it('completes on the final allowed model step after tool calls', async () => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async ({ request }) => {
        const toolMessageCount = request.messages.filter(
          (message) => message.role === 'tool'
        ).length

        if (toolMessageCount === 0) {
          return createAsyncStream([
            {
              kind: 'delta',
              responseId: 'resp-1',
              model: 'test-model',
              toolCalls: [
                {
                  argumentsMode: 'snapshot',
                  toolCall: {
                    id: 'tool-1',
                    index: 0,
                    type: 'function',
                    function: {
                      name: 'step_one',
                      arguments: '{"step":1}'
                    }
                  }
                }
              ],
              finishReason: 'tool_calls'
            },
            {
              kind: 'final',
              responseId: 'resp-1',
              model: 'test-model'
            }
          ])
        }

        if (toolMessageCount === 1) {
          return createAsyncStream([
            {
              kind: 'delta',
              responseId: 'resp-2',
              model: 'test-model',
              toolCalls: [
                {
                  argumentsMode: 'snapshot',
                  toolCall: {
                    id: 'tool-2',
                    index: 0,
                    type: 'function',
                    function: {
                      name: 'step_two',
                      arguments: '{"step":2}'
                    }
                  }
                }
              ],
              finishReason: 'tool_calls'
            },
            {
              kind: 'final',
              responseId: 'resp-2',
              model: 'test-model'
            }
          ])
        }

        return createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-3',
            model: 'test-model',
            content: 'Completed within step limit',
            finishReason: 'stop'
          },
          {
            kind: 'final',
            responseId: 'resp-3',
            model: 'test-model'
          }
        ])
      })
    }

    const toolExecutorDispatcher: ToolExecutorDispatcher = {
      dispatch: vi.fn(async (batch) => ({
        status: 'completed' as const,
        batchId: batch.batchId,
        stepId: batch.stepId,
        results: batch.calls.map((call) => ({
          stepId: batch.stepId,
          toolCallId: call.toolCallId,
          toolCallIndex: call.index,
          toolName: call.name,
          status: 'success' as const,
          content: {
            ok: true
          }
        }))
      }))
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        toolExecutorDispatcher
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-2b',
        submittedAt: Date.now(),
        userContent: [
          {
            type: 'input_text',
            text: 'complete within step limit'
          }
        ]
      },
      execution: {
        maxSteps: 3
      }
    })

    expect(result.status).toBe('completed')
    if (result.status !== 'completed') {
      throw new Error('Expected completed result')
    }
    expect(result.finalStep.content).toBe('Completed within step limit')
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(3)
    expect(toolExecutorDispatcher.dispatch).toHaveBeenCalledTimes(2)
  })

  it.each<[number | undefined, number]>([
    [3, 3],
    [undefined, 80]
  ])('stops tool loops at maxSteps=%s (effective %s)', async (maxSteps, expectedSteps) => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () =>
        createAsyncStream([
          {
            kind: 'delta',
            responseId: 'resp-loop',
            model: 'test-model',
            toolCalls: [
              {
                argumentsMode: 'snapshot',
                toolCall: {
                  id: `tool-${vi.mocked(modelStreamExecutor.execute).mock.calls.length}`,
                  index: 0,
                  type: 'function',
                  function: {
                    name: 'repeat_tool',
                    arguments: '{"again":true}'
                  }
                }
              }
            ],
            finishReason: 'tool_calls'
          },
          {
            kind: 'final',
            responseId: 'resp-loop',
            model: 'test-model'
          }
        ])
      )
    }

    const toolExecutorDispatcher: ToolExecutorDispatcher = {
      dispatch: vi.fn(async (batch) => ({
        status: 'completed' as const,
        batchId: batch.batchId,
        stepId: batch.stepId,
        results: batch.calls.map((call) => ({
          stepId: batch.stepId,
          toolCallId: call.toolCallId,
          toolCallIndex: call.index,
          toolName: call.name,
          status: 'success' as const,
          content: {
            ok: true
          }
        }))
      }))
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        toolExecutorDispatcher
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-budget-hard-limit',
        submittedAt: Date.now(),
        userContent: [
          {
            type: 'input_text',
            text: 'loop on tools'
          }
        ]
      },
      execution: {
        maxSteps
      }
    })

    expect(result.status).toBe('failed')
    if (result.status !== 'failed') {
      throw new Error('Expected failed result')
    }
    expect(result.failure.message).toContain(`AgentLoop exceeded maxSteps=${expectedSteps}`)
    expect(result.failure.message).toContain(`lastStepIndex=${expectedSteps - 1}`)
    expect(result.failure.message).toContain('lastToolCalls=repeat_tool')
    expect(modelStreamExecutor.execute).toHaveBeenCalledTimes(expectedSteps)
    expect(toolExecutorDispatcher.dispatch).toHaveBeenCalledTimes(expectedSteps)
  })

  it('emits step.failed even when the step fails before any delta is produced', async () => {
    const modelStreamExecutor: ModelStreamExecutor = {
      execute: vi.fn(async () => {
        throw new Error('executor failed before stream')
      })
    }
    const agentEventEmitter: AgentEventEmitter = {
      emitStepStarted: vi.fn(async () => {}),
      emitStepDelta: vi.fn(async () => {}),
      emitStepCompleted: vi.fn(async () => {}),
      emitStepFailed: vi.fn(async () => {}),
      emitStepAborted: vi.fn(async () => {}),
      emitToolAwaitingConfirmation: vi.fn(async () => {}),
      emitToolConfirmationDenied: vi.fn(async () => {}),
      emitToolExecutionStarted: vi.fn(async () => {}),
      emitToolExecutionOutput: vi.fn(async () => {}),
      emitToolExecutionCompleted: vi.fn(async () => {}),
      emitToolExecutionFailed: vi.fn(async () => {}),
      emitToolExecutionAborted: vi.fn(async () => {}),
      emitLoopCompleted: vi.fn(async () => {}),
      emitLoopFailed: vi.fn(async () => {}),
      emitLoopAborted: vi.fn(async () => {}),
      emitSteeringConsumed: vi.fn(async () => {})
    }

    const runtime = new DefaultAgentRuntime({
      requestSpecSource,
      runDescriptorSource,
      loopInputBootstrapper: new DefaultLoopInputBootstrapper(),
      runtimeInfrastructure: createDefaultRuntimeInfrastructure(),
      agentLoop: new DefaultAgentLoop(),
      agentLoopDependenciesFactory: new DefaultAgentLoopDependenciesFactory({
        modelStreamExecutor,
        agentEventEmitter
      })
    })

    const result = await runtime.run({
      hostRequest: {
        hostType: 'test',
        hostRequestId: 'req-3',
        submittedAt: Date.now(),
        userContent: [
          {
            type: 'input_text',
            text: 'fail immediately'
          }
        ]
      }
    })

    expect(result.status).toBe('failed')
    expect(agentEventEmitter.emitStepFailed).toHaveBeenCalledTimes(1)
    expect(agentEventEmitter.emitLoopFailed).toHaveBeenCalledTimes(1)
  })
})
