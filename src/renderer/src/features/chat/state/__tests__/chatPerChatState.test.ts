import type { MessageSegmentPatch } from '@shared/chat/render-events'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendTerminalOutput, trimToolLiveOutputTail } from '../chatRunUiStore'

type ChatStoreHook = typeof import('../chatStore')['useChatStore']

const messagePersistenceMocks = vi.hoisted(() => ({
  getMessagesByChatUuid: vi.fn(async () => [] as MessageEntity[]),
  updateMessage: vi.fn(),
  deleteMessage: vi.fn()
}))

vi.mock('@renderer/features/chat/persistenceService', () => ({
  messagePersistence: {
    getMessagesByChatUuid: messagePersistenceMocks.getMessagesByChatUuid,
    saveMessage: vi.fn(async () => 1),
    updateMessage: messagePersistenceMocks.updateMessage,
    patchMessageUiState: vi.fn(),
    deleteMessage: messagePersistenceMocks.deleteMessage
  }
}))

let useChatStore: ChatStoreHook

function createMessage(
  id: number,
  chatUuid: string,
  content: string,
  segments: MessageSegment[] = []
): MessageEntity {
  return {
    id,
    chatUuid,
    body: {
      role: 'assistant',
      content,
      segments
    }
  }
}

describe('chat per-chat state buffers', () => {
  beforeAll(async () => {
    vi.stubGlobal('__APP_VERSION__', 'test')
    useChatStore = (await import('../chatStore')).useChatStore
  })

  beforeEach(() => {
    messagePersistenceMocks.updateMessage.mockReset()
    messagePersistenceMocks.deleteMessage.mockReset()
    useChatStore.setState({
      currentChatId: 2,
      currentChatUuid: 'chat-2',
      messages: [],
      preview: { message: null },
      transcriptBuffersByChatUuid: {},
      runPhase: 'idle',
      postRunJobs: {
        title: 'idle',
        compression: 'idle'
      },
      lastRunOutcome: 'idle',
      runUiByChatUuid: {},
      compressionSummaryRevisionByChatUuid: {},
      chatSkillsRevisionByChatUuid: {},
      scrollHint: { type: 'none' },
      toolLiveOutputs: {}
    })
  })

  it('rejects an older committed segment patch after a final message', () => {
    const message = { ...createMessage(100, 'chat-2', 'final'), revision: 3 }
    useChatStore.getState().upsertMessageForChat('chat-2', message)
    const patch: MessageSegmentPatch = { segment: {
      type: 'text', segmentId: 'text-1', timestamp: 1, content: 'stale'
    } }
    useChatStore.getState().patchMessageSegmentForChat('chat-2', 100, patch, 2)
    expect(useChatStore.getState().messages[0]).toEqual(message)
    useChatStore.getState().patchMessageSegmentForChat('chat-2', 100, patch, 4)
    expect(useChatStore.getState().messages[0].revision).toBe(4)
    expect(useChatStore.getState().messages[0].body.segments?.[0].content).toBe('stale')
  })

  it('keeps a 64 KiB tail per live tool output stream and ignores stale batches', () => {
    const oversizedStdout = `prefix-${'x'.repeat(70 * 1024)}`
    const actions = useChatStore.getState()

    actions.appendToolLiveOutput({
      toolCallId: 'tool-live',
      sequence: 2,
      chunks: [
        { stream: 'stdout', text: oversizedStdout },
        { stream: 'stderr', text: 'warning' }
      ],
      stdoutBytes: Buffer.byteLength(oversizedStdout),
      stderrBytes: 7
    }, 'submission-live', 'chat-live')
    actions.appendToolLiveOutput({
      toolCallId: 'tool-live',
      sequence: 1,
      chunks: [{ stream: 'stdout', text: 'stale' }],
      stdoutBytes: 5,
      stderrBytes: 0
    }, 'submission-live', 'chat-live')

    const liveOutput = useChatStore.getState().toolLiveOutputs['chat-live:tool-live']
    expect(new TextEncoder().encode(liveOutput.stdout).byteLength).toBeLessThanOrEqual(64 * 1024)
    expect(liveOutput.stdout.endsWith('x')).toBe(true)
    expect(liveOutput.stdout).not.toContain('stale')
    expect(liveOutput.stderr).toBe('warning')

    useChatStore.getState().appendToolLiveOutput({
      toolCallId: 'tool-live',
      sequence: 1,
      chunks: [{ stream: 'stdout', text: 'other' }],
      stdoutBytes: 5,
      stderrBytes: 0
    }, 'submission-other', 'chat-other')
    useChatStore.getState().clearToolLiveOutputs('submission-live')
    expect(useChatStore.getState().toolLiveOutputs['chat-live:tool-live']).toBeUndefined()
    expect(useChatStore.getState().toolLiveOutputs['chat-other:tool-live']?.stdout).toBe('other')
  })

  it('resets live output when a later submission reuses the same tool call id', () => {
    const actions = useChatStore.getState()
    actions.appendToolLiveOutput({
      toolCallId: 'tool-reused',
      sequence: 4,
      chunks: [{ stream: 'stdout', text: 'old run' }],
      stdoutBytes: 7,
      stderrBytes: 0
    }, 'submission-old', 'chat-live')
    actions.appendToolLiveOutput({
      toolCallId: 'tool-reused',
      sequence: 1,
      chunks: [{ stream: 'stdout', text: 'new run' }],
      stdoutBytes: 7,
      stderrBytes: 0
    }, 'submission-new', 'chat-live')

    expect(useChatStore.getState().toolLiveOutputs['chat-live:tool-reused']).toMatchObject({
      submissionId: 'submission-new',
      sequence: 1,
      stdout: 'new run'
    })

    useChatStore.getState().clearToolLiveOutput(
      'tool-reused',
      'submission-old',
      'chat-live'
    )
    expect(useChatStore.getState().toolLiveOutputs['chat-live:tool-reused']?.stdout)
      .toBe('new run')

    useChatStore.getState().clearToolLiveOutput(
      'tool-reused',
      'submission-new',
      'chat-live'
    )
    expect(useChatStore.getState().toolLiveOutputs['chat-live:tool-reused']).toBeUndefined()
  })

  it('renders carriage-return progress as one updating terminal line', () => {
    const first = appendTerminalOutput('', 'Downloading 10%\r')
    const second = appendTerminalOutput(
      first.text,
      'Downloading 20%\rDownloading 30%\r\nDone\n',
      first.pendingCarriageReturn
    )

    expect(second).toEqual({
      text: 'Downloading 30%\nDone\n',
      pendingCarriageReturn: false
    })
  })

  it('keeps a Unicode scalar boundary when trimming emoji output', () => {
    const trimmed = trimToolLiveOutputTail(`prefix-${'🙂'.repeat(20)}`, 17)

    expect(trimmed).not.toContain('\uFFFD')
    expect(trimmed.charCodeAt(0)).not.toBeGreaterThanOrEqual(0xDC00)
    expect(new TextEncoder().encode(trimmed).byteLength).toBeLessThanOrEqual(17)
  })

  it('stores background chat messages outside the visible transcript', () => {
    const message = createMessage(1, 'chat-1', 'background')

    useChatStore.getState().upsertMessageForChat('chat-1', message)

    const state = useChatStore.getState()
    expect(state.messages).toEqual([])
    expect(state.transcriptBuffersByChatUuid['chat-1'].messages).toEqual([message])
  })

  it.each(['chat-1', 'chat-2'])('commits the message and clears only %s preview in one publication', (chatUuid) => {
    const actions = useChatStore.getState()
    actions.replacePreviewMessageForChat('chat-1', createMessage(1, 'chat-1', 'background preview'))
    actions.replacePreviewMessageForChat('chat-2', createMessage(2, 'chat-2', 'active preview'))
    const before = useChatStore.getState()
    const otherChatUuid = chatUuid === 'chat-1' ? 'chat-2' : 'chat-1'
    const committed = createMessage(3, chatUuid, 'committed')
    const publish = vi.fn()
    const unsubscribe = useChatStore.subscribe(publish)
    actions.upsertMessageForChat(chatUuid, committed, { clearPreview: true })
    unsubscribe()

    expect(publish).toHaveBeenCalledTimes(1)
    const published = useChatStore.getState()
    expect(publish.mock.calls[0][0]).toBe(published)
    const target = published.transcriptBuffersByChatUuid[chatUuid]
    expect(target).toEqual({ messages: [committed], preview: { message: null } })
    expect(published.transcriptBuffersByChatUuid[otherChatUuid]).toBe(before.transcriptBuffersByChatUuid[otherChatUuid])
    expect(published.messages).toBe(chatUuid === 'chat-2' ? target.messages : before.messages)
    expect(published.preview).toBe(chatUuid === 'chat-2' ? target.preview : before.preview)
  })

  it('commits and clears an unscoped preview in one publication', () => {
    const body: ChatMessage = { role: 'assistant', content: 'committed', segments: [] }
    useChatStore.setState({ currentChatId: null, currentChatUuid: null })
    const actions = useChatStore.getState()
    actions.replacePreviewMessage({ body: { ...body, content: 'preview' } })
    const publish = vi.fn()
    const unsubscribe = useChatStore.subscribe(publish)
    const committed = { id: 1, body }
    actions.upsertMessage(committed, { clearPreview: true })
    unsubscribe()

    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish.mock.calls[0][0]).toMatchObject({
      messages: [committed],
      preview: { message: null },
      transcriptBuffersByChatUuid: {}
    })
  })

  it('restores buffered transcript when a chat becomes visible', () => {
    const persisted = createMessage(1, 'chat-1', 'persisted')
    const streamed = createMessage(2, 'chat-1', 'streamed')
    useChatStore.getState().upsertMessageForChat('chat-1', streamed)

    useChatStore.setState({
      currentChatId: 1,
      currentChatUuid: 'chat-1'
    })
    useChatStore.getState().restoreTranscriptForChat('chat-1', [persisted])

    expect(useChatStore.getState().messages.map(message => message.id)).toEqual([1, 2])
  })

  it('preserves order and identity while merging drafts, duplicate ids and an updated buffer', () => {
    const persisted = { ...createMessage(1, 'chat-2', 'one'), revision: 3 }
    const draft = { body: { role: 'user', content: 'draft' } } as MessageEntity
    const appended = { ...createMessage(2, 'chat-2', 'old'), revision: 1 }
    const updated = { ...appended, revision: 2, body: { ...appended.body, content: 'two' } }
    useChatStore.setState({ transcriptBuffersByChatUuid: {
      'chat-2': { messages: [{ ...persisted }, draft, appended, updated], preview: { message: null } }
    } })
    useChatStore.getState().restoreTranscriptForChat('chat-2', [persisted])
    const result = useChatStore.getState().messages
    expect(result).toHaveLength(3)
    expect(result[0]).toBe(persisted)
    expect(result[1]).toBe(draft)
    expect(result[2]).toEqual(updated)
  })

  it('keeps run status scoped by chatUuid', () => {
    useChatStore.getState().setRunPhaseForChat('chat-1', 'streaming')
    useChatStore.getState().setPostRunJobStateForChat('chat-1', 'compression', 'pending')

    let state = useChatStore.getState()
    expect(state.runPhase).toBe('idle')
    expect(state.postRunJobs.compression).toBe('idle')
    expect(state.getRunStatusForChat('chat-1')).toEqual({
      runPhase: 'streaming',
      postRunJobs: {
        title: 'idle',
        compression: 'pending'
      },
      lastRunOutcome: 'idle'
    })

    useChatStore.setState({
      currentChatUuid: 'chat-1'
    })
    useChatStore.getState().restoreRunStatusForChat('chat-1')

    state = useChatStore.getState()
    expect(state.runPhase).toBe('streaming')
    expect(state.postRunJobs.compression).toBe('pending')
  })

  it('invalidates compression summary snapshots per chat', () => {
    const actions = useChatStore.getState()

    actions.invalidateCompressionSummariesForChat('chat-1')
    actions.invalidateCompressionSummariesForChat('chat-1')
    actions.invalidateCompressionSummariesForChat('chat-2')

    expect(useChatStore.getState().compressionSummaryRevisionByChatUuid).toEqual({
      'chat-1': 2,
      'chat-2': 1
    })
  })

  it('invalidates active skills for the target chat without changing another chat revision', () => {
    const actions = useChatStore.getState()

    actions.bumpChatSkillsRevision('chat-1')
    actions.bumpChatSkillsRevision('chat-1')
    actions.bumpChatSkillsRevision('chat-2')

    expect(useChatStore.getState().chatSkillsRevisionByChatUuid).toEqual({
      'chat-1': 2,
      'chat-2': 1
    })
    expect(useChatStore.getState().currentChatUuid).toBe('chat-2')
  })

  it('updates and deletes messages from a background chat buffer', async () => {
    const original = createMessage(1, 'chat-1', 'error')
    useChatStore.getState().upsertMessageForChat('chat-1', original)

    await useChatStore.getState().updateMessageForChat('chat-1', createMessage(1, 'chat-1', 'fixed'))

    expect(messagePersistenceMocks.updateMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 1,
      chatUuid: 'chat-1'
    }))
    expect(useChatStore.getState().transcriptBuffersByChatUuid['chat-1'].messages[0].body.content).toBe('fixed')

    await useChatStore.getState().deleteMessageForChat('chat-1', 1)

    expect(messagePersistenceMocks.deleteMessage).toHaveBeenCalledWith(1)
    expect(useChatStore.getState().transcriptBuffersByChatUuid['chat-1'].messages).toEqual([])
  })

  it('skips appending a duplicate run error segment to an assistant message', async () => {
    const existingError: ErrorSegment = {
      type: 'error',
      segmentId: 'committed:step-1:error',
      error: {
        name: 'Error',
        message: 'HTTP 400 Bad Request',
        timestamp: 100
      }
    }
    const original = createMessage(1, 'chat-1', '', [existingError])
    useChatStore.getState().upsertMessageForChat('chat-1', original)

    const error = new Error('HTTP 400 Bad Request')
    const messageId = await useChatStore.getState().updateLastAssistantMessageWithErrorForChat('chat-1', error)

    const message = useChatStore.getState().transcriptBuffersByChatUuid['chat-1'].messages[0]
    expect(messageId).toBe(1)
    expect(message.body.segments).toHaveLength(1)
    expect(message.body.segments?.[0]).toBe(existingError)
    expect(messagePersistenceMocks.updateMessage).not.toHaveBeenCalled()
  })

  it('appends a distinct run error segment to the last assistant message', async () => {
    const existingError: ErrorSegment = {
      type: 'error',
      segmentId: 'committed:step-1:error',
      error: {
        name: 'Error',
        message: 'HTTP 400 Bad Request',
        timestamp: 100
      }
    }
    const original = createMessage(1, 'chat-1', '', [existingError])
    useChatStore.getState().upsertMessageForChat('chat-1', original)

    await useChatStore.getState().updateLastAssistantMessageWithErrorForChat('chat-1', new Error('HTTP 429 Too Many Requests'))

    const message = useChatStore.getState().transcriptBuffersByChatUuid['chat-1'].messages[0]
    expect(message.body.segments).toHaveLength(2)
    expect(messagePersistenceMocks.updateMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 1,
      body: expect.objectContaining({
        segments: expect.arrayContaining([
          expect.objectContaining({
            type: 'error',
            error: expect.objectContaining({
              message: 'HTTP 429 Too Many Requests'
            })
          })
        ])
      })
    }))
  })

  it('tracks and clears optimistic pending user messages', () => {
    useChatStore.getState().setPendingUserMessage({
      submissionId: 'submission-1',
      chatUuid: null,
      text: 'hello',
      mediaCtx: [],
      createdAt: 100
    })

    expect(useChatStore.getState().pendingUserMessage?.text).toBe('hello')

    useChatStore.getState().clearPendingUserMessage('other-submission')
    expect(useChatStore.getState().pendingUserMessage?.submissionId).toBe('submission-1')

    useChatStore.getState().clearPendingUserMessage('submission-1')
    expect(useChatStore.getState().pendingUserMessage).toBeNull()
  })
  it('restores the newer database revision instead of a stale buffer in both recovery paths', async () => {
    const partial = { ...createMessage(10, 'chat-2', ''), revision: 2 }
    const final = { ...createMessage(10, 'chat-2', 'final answer'), revision: 8 }
    useChatStore.getState().upsertMessageForChat('chat-2', partial)
    useChatStore.getState().restoreTranscriptForChat('chat-2', [final])
    expect(useChatStore.getState().messages[0]).toEqual(final)
    useChatStore.getState().setMessages([partial])
    messagePersistenceMocks.getMessagesByChatUuid.mockResolvedValueOnce([final])
    await useChatStore.getState().loadMessagesByChatUuid('chat-2')
    expect(useChatStore.getState().messages[0]).toEqual(final)
  })

  it('keeps a newer event received while an older snapshot is loading', async () => {
    const snapshot = { ...createMessage(10, 'chat-2', 'old'), revision: 2 }
    const event = { ...createMessage(10, 'chat-2', 'new'), revision: 3 }
    let release!: (messages: MessageEntity[]) => void
    messagePersistenceMocks.getMessagesByChatUuid.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const loading = useChatStore.getState().loadMessagesByChatUuid('chat-2')
    useChatStore.getState().upsertMessageForChat('chat-2', event)
    release([snapshot])
    await loading
    expect(useChatStore.getState().messages[0]).toEqual(event)
  })

  it('keeps the selected transcript when another chat history read finishes', async () => {
    const snapshot = { ...createMessage(10, 'chat-2', 'loaded'), revision: 2 }
    const visible = { ...createMessage(11, 'chat-3', 'selected'), revision: 1 }
    let release!: (messages: MessageEntity[]) => void
    messagePersistenceMocks.getMessagesByChatUuid.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const loading = useChatStore.getState().loadMessagesByChatUuid('chat-2')
    useChatStore.setState({ currentChatUuid: 'chat-3', messages: [visible] })
    release([snapshot])
    await loading
    expect(useChatStore.getState().messages).toEqual([visible])
    expect(useChatStore.getState().transcriptBuffersByChatUuid['chat-2'].messages).toEqual([snapshot])
  })

})
