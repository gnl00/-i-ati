import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_HOST_EVENTS } from '@shared/chat/host-events'
import { CHAT_RENDER_EVENTS } from '@shared/chat/render-events'

vi.mock('../preparation', () => ({
  ChatPreparationPipeline: class {}
}))

vi.mock('../finalize/ChatFinalizeService', () => ({
  ChatFinalizeService: class {}
}))

import { ChatAgentAdapter } from '../ChatAgentAdapter'

describe('ChatAgentAdapter', () => {
  const prepared = {
    runSpec: {
      submissionId: 'submission-1',
      modelContext: {
        model: { id: 'model-1' }
      }
    },
    chatContext: {
      chat: {
        id: 1,
        uuid: 'chat-1'
      },
      workspacePath: './workspaces/chat-1',
      historyMessages: [
        {
          id: 11,
          body: {
            role: 'assistant',
            content: 'history'
          }
        }
      ],
      createdMessages: [
        {
          id: 101,
          body: {
            role: 'user',
            content: 'hello'
          }
        }
      ],
      earlyEmittedMessageIds: [],
      messageEntities: [],
      assistantDraft: {
        body: {
          role: 'assistant',
          content: ''
        }
      }
    }
  } as any

  let preparationPipeline: { prepare: ReturnType<typeof vi.fn> }
  let finalizeService: {
    finalizeAssistantMessage: ReturnType<typeof vi.fn>
    settleAbortedAssistantMessage: ReturnType<typeof vi.fn>
    createRunStoppedBoundaryMessage: ReturnType<typeof vi.fn>
    finalizeChatEntity: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    preparationPipeline = {
      prepare: vi.fn(async () => prepared)
    }
    finalizeService = {
      finalizeAssistantMessage: vi.fn(),
      settleAbortedAssistantMessage: vi.fn(),
      createRunStoppedBoundaryMessage: vi.fn(() => ({
        id: 103,
        body: {
          role: 'assistant',
          source: 'run_stopped',
          content: '<run_boundary status="stopped" reason="user_cancelled"></run_boundary>'
        }
      })),
      finalizeChatEntity: vi.fn()
    }
  })

  it('emits created messages that remain after preparation', async () => {
    const adapter = new ChatAgentAdapter(preparationPipeline as any, finalizeService as any)
    const emitter = {
      emit: vi.fn()
    } as any

    const result = await adapter.prepareRun({ submissionId: 'submission-1' } as any, emitter)

    expect(result).toBe(prepared)
    expect(emitter.emit).toHaveBeenCalledWith(CHAT_RENDER_EVENTS.MESSAGE_CREATED, {
      message: prepared.chatContext.createdMessages[0]
    })
  })

  it('skips created messages already emitted during preparation', async () => {
    const visionObservation = {
      id: 202,
      body: {
        role: 'user',
        source: 'vision_observation',
        content: '<vision_observation>summary</vision_observation>'
      }
    }
    const preparedWithEarlyMessage = {
      ...prepared,
      chatContext: {
        ...prepared.chatContext,
        createdMessages: [
          prepared.chatContext.createdMessages[0],
          visionObservation
        ],
        earlyEmittedMessageIds: [101]
      }
    }
    preparationPipeline.prepare.mockResolvedValueOnce(preparedWithEarlyMessage)
    const adapter = new ChatAgentAdapter(preparationPipeline as any, finalizeService as any)
    const emitter = {
      emit: vi.fn()
    } as any

    const result = await adapter.prepareRun({ submissionId: 'submission-1' } as any, emitter)

    expect(result).toBe(preparedWithEarlyMessage)
    expect(emitter.emit).toHaveBeenCalledTimes(1)
    expect(emitter.emit).toHaveBeenCalledWith(CHAT_RENDER_EVENTS.MESSAGE_CREATED, {
      message: visionObservation
    })
  })

  it('maps chat context into a narrow step runtime context', () => {
    const adapter = new ChatAgentAdapter(preparationPipeline as any, finalizeService as any)

    const result = adapter.createStepRuntimeContext(prepared.chatContext)

    expect(result).toEqual({
      messageEntities: prepared.chatContext.messageEntities,
      chatId: prepared.chatContext.chat.id,
      chatUuid: prepared.chatContext.chat.uuid
    })
  })

  it.each([false, true])('emits the final assistant exactly once in post-run history (already persisted: %s)', async alreadyPersisted => {
    const adapter = new ChatAgentAdapter(preparationPipeline as any, finalizeService as any)
    const usage = {
      promptTokens: 12,
      completionTokens: 8,
      totalTokens: 20
    }
    const finalizedAssistantMessage = {
      id: 102,
      tokens: 20,
      body: {
        role: 'assistant',
        content: 'hello',
        emotion: {
          label: 'happiness',
          emoji: '😊',
          intensity: 5,
          source: 'computed'
        },
        typewriterCompleted: true
      }
    }
    const finalizedChat = {
      ...prepared.chatContext.chat,
      title: 'hello'
    }

    finalizeService.finalizeAssistantMessage.mockResolvedValue(finalizedAssistantMessage)
    finalizeService.finalizeChatEntity.mockReturnValue(finalizedChat)

    const user = prepared.chatContext.createdMessages[0]
    const draft = { id: 102, body: { role: 'assistant', content: 'draft' } }
    const toolResult = { id: 103, body: { role: 'tool', content: 'result' } }
    const messageEntities = alreadyPersisted ? [user, draft, toolResult] : [user]

    const emitter = {
      emit: vi.fn()
    } as any

    const result = await adapter.finalizeRun({
      input: {
        submissionId: 'submission-1',
        input: { textCtx: 'hi' },
        modelRef: { modelId: 'model-vision', accountId: 'account-vision' },
        chatModelRef: { modelId: 'model-1', accountId: 'account-1' }
      } as any,
      runSpec: prepared.runSpec as any,
      chatContext: { ...prepared.chatContext, messageEntities },
      stepResult: {
        usage
      },
      emitter,
      stepCommitter: {
        getFinalAssistantMessage: () => finalizedAssistantMessage as any,
        getLastUsage: () => undefined
      }
    })

    expect(emitter.emit).toHaveBeenCalledWith(CHAT_RENDER_EVENTS.MESSAGE_CREATED, {
      message: finalizedAssistantMessage
    })
    expect(finalizeService.finalizeAssistantMessage).toHaveBeenCalledWith(
      prepared.chatContext.chat,
      finalizedAssistantMessage,
      usage,
      prepared.chatContext.emotionEnabled
    )
    expect(finalizeService.finalizeChatEntity).toHaveBeenCalledWith(
      prepared.chatContext.chat,
      'hi',
      { modelId: 'model-vision', accountId: 'account-vision' },
      { modelId: 'model-1', accountId: 'account-1' }
    )
    expect(emitter.emit).toHaveBeenCalledWith(CHAT_HOST_EVENTS.CHAT_UPDATED, {
      chatEntity: finalizedChat
    })
    expect(result.runResult.assistantMessageId).toBe(102)
    expect(result.runResult.usage).toEqual(usage)
    expect(result.postRunInput.messageBuffer).toEqual(alreadyPersisted
      ? [user, finalizedAssistantMessage, toolResult]
      : [user, finalizedAssistantMessage])
    expect(result.postRunInput.usage).toEqual(usage)
  })

  it('passes run message entities when settling an aborted assistant message', async () => {
    const adapter = new ChatAgentAdapter(preparationPipeline as any, finalizeService as any)
    const finalAssistantMessage = {
      body: {
        role: 'assistant',
        content: '',
        toolCalls: []
      }
    }
    const emitter = {
      emit: vi.fn()
    } as any

    await adapter.abortRun({
      chatContext: prepared.chatContext as any,
      submissionId: 'submission-1',
      emitter,
      stepCommitter: {
        getFinalAssistantMessage: () => finalAssistantMessage as any,
        getLastUsage: () => undefined
      }
    })

    expect(finalizeService.settleAbortedAssistantMessage).toHaveBeenCalledWith(
      prepared.chatContext.chat,
      finalAssistantMessage,
      prepared.chatContext.messageEntities,
      prepared.chatContext.emotionEnabled
    )
    expect(finalizeService.createRunStoppedBoundaryMessage).toHaveBeenCalledWith(
      prepared.chatContext.chat,
      finalAssistantMessage,
      {
        submissionId: 'submission-1',
        reason: 'user_cancelled'
      }
    )
    expect(emitter.emit).toHaveBeenCalledWith(CHAT_RENDER_EVENTS.MESSAGE_CREATED, {
      message: expect.objectContaining({
        id: 103,
        body: expect.objectContaining({
          source: 'run_stopped'
        })
      })
    })
  })

  it('emits settled aborted assistant messages and then adds a stop boundary', async () => {
    const adapter = new ChatAgentAdapter(preparationPipeline as any, finalizeService as any)
    const finalAssistantMessage = {
      body: {
        role: 'assistant',
        content: 'partial',
        toolCalls: []
      }
    }
    const settledMessage = {
      id: 104,
      body: {
        role: 'assistant',
        content: 'partial'
      }
    }
    finalizeService.settleAbortedAssistantMessage.mockResolvedValue(settledMessage)
    const emitter = {
      emit: vi.fn()
    } as any

    await adapter.abortRun({
      chatContext: prepared.chatContext as any,
      submissionId: 'submission-2',
      emitter,
      stepCommitter: {
        getFinalAssistantMessage: () => finalAssistantMessage as any,
        getLastUsage: () => undefined
      }
    })

    expect(finalizeService.createRunStoppedBoundaryMessage).toHaveBeenCalledWith(
      prepared.chatContext.chat,
      finalAssistantMessage,
      {
        submissionId: 'submission-2',
        reason: 'user_cancelled'
      }
    )
    expect(emitter.emit).toHaveBeenCalledWith(CHAT_RENDER_EVENTS.MESSAGE_CREATED, {
      message: settledMessage
    })
    expect(emitter.emit).toHaveBeenCalledWith(CHAT_RENDER_EVENTS.MESSAGE_CREATED, {
      message: expect.objectContaining({
        id: 103,
        body: expect.objectContaining({
          source: 'run_stopped'
        })
      })
    })
  })
})
