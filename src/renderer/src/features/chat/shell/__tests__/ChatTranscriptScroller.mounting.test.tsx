// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/explicit-function-return-type */

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatRunScrollHint } from '@renderer/features/chat/state/chatRunUiStore'
import { mapAssistantMessage } from '../../message/assistant-message/model/assistantMessageMapper'
import { useReasoningDisclosureChoice } from '../../message/assistant-message/ReasoningDisclosureContext'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function ReasoningChoiceProbe({ keys }: { keys: readonly string[] }): React.ReactElement {
  const [choice, setChoice] = useReasoningDisclosureChoice(keys)
  return (
    <div data-reasoning-reader>
      <button type="button" data-testid={`reasoning-choice:${keys[0]}`} onClick={() => setChoice(!choice)}>
        {String(choice)}
      </button>
    </div>
  )
}

const scrollerMocks = vi.hoisted(() => ({
  chatStore: null as unknown as {
    setState: (state: Partial<{
      preview: { message: MessageEntity | null }
      scrollHint: ChatRunScrollHint
    }>, replace?: boolean) => void
  },
  messageRenders: {} as Record<number, number>,
  itemRenders: 0,
  scrollToMessage: vi.fn(() => true),
  visibility: {
    currentAnchorId: null,
    visibleMessageIds: [] as string[],
  },
  store: {
    preview: { message: null as MessageEntity | null },
    scrollHint: { type: 'none' } as ChatRunScrollHint,
    clearScrollHint: vi.fn(),
    upsertMessage: vi.fn(),
    patchMessageUiState: vi.fn(),
  },
}))

vi.mock('@renderer/shared/components/ui/message-scroller', () => {
  const Provider = ({ children, autoScroll }: React.PropsWithChildren<{ autoScroll: boolean }>) => (
    <div data-auto-scroll={String(autoScroll)}>{children}</div>
  )
  const Root = ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
    <div {...props}>{children}</div>
  )
  const Viewport = ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
    <div {...props}>{children}</div>
  )
  const Content = ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
    <div {...props}>{children}</div>
  )
  const Item = ({ children, messageId, scrollAnchor, ...props }: React.PropsWithChildren<{
    messageId?: string
    scrollAnchor?: boolean
  }>) => {
    scrollerMocks.itemRenders++
    return (
    <div data-testid="message-scroller-item" data-message-id={messageId} data-scroll-anchor={String(scrollAnchor)} {...props}>
      {children}
    </div>
    )
  }
  const Button = (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" data-testid="jump-to-latest" {...props} />
  )

  return {
    MessageScrollerProvider: Provider,
    MessageScroller: Root,
    MessageScrollerViewport: Viewport,
    MessageScrollerContent: Content,
    MessageScrollerItem: Item,
    MessageScrollerButton: Button,
    useMessageScroller: () => ({ scrollToMessage: scrollerMocks.scrollToMessage }),
    useMessageScrollerVisibility: () => scrollerMocks.visibility,
  }
})

vi.mock('@renderer/features/chat/message/ChatMessageComponent', () => ({
  default: ({ messageId = -1, message, previewMessage, pendingAssistantModel }: {
    messageId?: number
    message?: ChatMessage
    previewMessage?: ChatMessage
    pendingAssistantModel?: { model?: string }
  }) => {
    scrollerMocks.messageRenders[messageId] = (scrollerMocks.messageRenders[messageId] ?? 0) + 1
    const reasoning = mapAssistantMessage({
      committedMessage: message ?? { role: 'assistant', content: '', segments: [] },
      previewMessage
    }, { isLatest: true, isStreaming: true, accounts: [], providerDefinitions: [] })
      .transcript.supportUnits.flatMap(unit => unit.type === 'single' && unit.item.reasoningDisclosureKeys
        ? [unit.item.reasoningDisclosureKeys]
        : [])
    return (
      <div data-testid="chat-message" data-role={message?.role ?? 'assistant'}>
        {String(previewMessage?.content ?? pendingAssistantModel?.model ?? message?.content ?? '')}
        {reasoning.map(keys => <ReasoningChoiceProbe key={keys[0]} keys={keys} />)}
      </div>
    )
  },
}))

vi.mock('@renderer/features/chat/state/chatStore', async () => {
  const { create } = await import('zustand')
  const useChatStore = create(() => scrollerMocks.store)
  scrollerMocks.chatStore = {
    setState: (state, replace) => {
      if (replace) useChatStore.setState({ ...scrollerMocks.store, ...state }, true)
      else useChatStore.setState(state)
    },
  }
  return { useChatStore }
})

import ChatTranscriptScroller from '../ChatTranscriptScroller'

const createMessage = (id: number, role: 'user' | 'assistant'): MessageEntity => ({
  id,
  body: {
    role,
    content: role === 'user' ? `question-${id}` : `answer-${id}`,
    segments: [],
  },
})

describe('ChatTranscriptScroller mounted bodies', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    scrollerMocks.visibility = { currentAnchorId: null, visibleMessageIds: [] }
    scrollerMocks.store.scrollHint = { type: 'none' }
    scrollerMocks.store.preview = { message: null }
    scrollerMocks.chatStore.setState(scrollerMocks.store, true)
    scrollerMocks.messageRenders = {}
    scrollerMocks.itemRenders = 0
    scrollerMocks.store.clearScrollHint.mockReset()
    scrollerMocks.scrollToMessage.mockReset()
    scrollerMocks.scrollToMessage.mockReturnValue(true)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    window.getSelection()?.removeAllRanges()
    container.remove()
  })

  const renderScroller = async ({
    chatUuid = 'chat-a',
    previewRenderIndex = -1,
    displayMessages,
    latestUserIndex = -1,
    lastAssistantIndex = -1,
    lastMessageIndex = -1,
    hasCurrentTurnAssistant = false,
    shouldRenderPendingAssistant = false,
    scrollHint = { type: 'none' } as ChatRunScrollHint,
  }: {
    chatUuid?: string
    previewRenderIndex?: number
    displayMessages: MessageEntity[]
    latestUserIndex?: number
    lastAssistantIndex?: number
    lastMessageIndex?: number
    hasCurrentTurnAssistant?: boolean
    shouldRenderPendingAssistant?: boolean
    scrollHint?: ChatRunScrollHint
  }) => {
    scrollerMocks.store.scrollHint = scrollHint
    await act(async () => {
      scrollerMocks.chatStore.setState({ scrollHint })
      root.render(
        <ChatTranscriptScroller
          chatUuid={chatUuid}
          displayMessages={displayMessages}
          previewRenderIndex={previewRenderIndex}
          lastAssistantIndex={lastAssistantIndex}
          lastMessageIndex={lastMessageIndex}
          latestUserIndex={latestUserIndex}
          hasCurrentTurnAssistant={hasCurrentTurnAssistant}
          shouldRenderPendingAssistant={shouldRenderPendingAssistant}
          pendingAssistantModel={{ model: 'test-model' }}
          topOcclusionPx={56}
          isRunStreaming={false}
        />,
      )
    })
  }

  it('updates only the preview owner and reads the latest preview when jumping', async () => {
    const messages = [createMessage(1, 'user'), createMessage(2, 'assistant')]
    await renderScroller({ displayMessages: messages, lastAssistantIndex: 1,
      lastMessageIndex: 1, latestUserIndex: 0, hasCurrentTurnAssistant: true, previewRenderIndex: 1 })
    const userRenders = scrollerMocks.messageRenders[1]
    const assistantRenders = scrollerMocks.messageRenders[2]
    const itemRenders = scrollerMocks.itemRenders
    const node = container.querySelector('[data-message-id="2"]')
    const latest = { ...messages[1], body: { ...messages[1].body, content: 'Latest patch',
      segments: [{ segmentId: 'text-1', type: 'text', content: 'Latest patch', timestamp: 1 }] } } as MessageEntity
    await act(async () => scrollerMocks.chatStore.setState({ preview: { message: latest } }))
    expect(container.textContent).toContain('Latest patch')
    expect(scrollerMocks.itemRenders).toBe(itemRenders)
    expect(scrollerMocks.messageRenders[1]).toBe(userRenders)
    expect(scrollerMocks.messageRenders[2]).toBe(assistantRenders + 1)
    expect(container.querySelector('[data-message-id="2"]')).toBe(node)
    await act(async () => container.querySelector('button')!.click())
    expect(scrollerMocks.store.upsertMessage).toHaveBeenCalledWith({ ...latest,
      body: { ...latest.body, typewriterCompleted: true } })
    await act(async () => scrollerMocks.chatStore.setState({ preview: { message: null } }))
    expect(container.textContent).not.toContain('Latest patch')
  })

  it('renders preview patches before the assistant message is committed', async () => {
    await renderScroller({ displayMessages: [createMessage(1, 'user')], latestUserIndex: 0,
      shouldRenderPendingAssistant: true })
    await act(async () => scrollerMocks.chatStore.setState({ preview: {
      message: { body: { role: 'assistant', content: 'Pending preview' } } as MessageEntity
    } }))
    expect(container.textContent).toContain('Pending preview')
  })

  it('mounts every historical body without waiting for visibility', async () => {
    const messages = Array.from({ length: 6 }, (_, index) =>
      createMessage(index + 1, index % 2 === 0 ? 'user' : 'assistant'),
    )
    await renderScroller({ displayMessages: messages })
    expect(container.querySelectorAll('[data-testid="message-scroller-item"]')).toHaveLength(6)
    expect(container.querySelectorAll('[data-testid="chat-message"]')).toHaveLength(6)
    expect(container.querySelector('[data-testid="message-body-placeholder"]')).toBeNull()

    const historicalBody = container.querySelector('[data-message-id="3"] [data-testid="chat-message"]')
    scrollerMocks.visibility = { currentAnchorId: null, visibleMessageIds: ['3'] }
    await renderScroller({ displayMessages: messages })
    expect(container.querySelector('[data-message-id="3"] [data-testid="chat-message"]')).toBe(historicalBody)
  })

  it('keeps search navigation and mounts the next conversation bodies immediately', async () => {
    const messages = Array.from({ length: 6 }, (_, index) =>
      createMessage(index + 1, index % 2 === 0 ? 'user' : 'assistant'),
    )
    await renderScroller({ displayMessages: messages,
      scrollHint: { type: 'search-result', chatUuid: 'chat-a', messageId: 3 } })
    expect(scrollerMocks.scrollToMessage).toHaveBeenCalledWith('3', {
      align: 'start', behavior: 'auto', scrollMargin: 56,
    })
    await renderScroller({ chatUuid: 'chat-b', displayMessages: messages })
    expect(container.querySelectorAll('[data-testid="chat-message"]')).toHaveLength(6)
  })

  it('keeps the pending assistant shell and row mounted when preview promotes directly', async () => {
    const user = createMessage(1, 'user')
    const assistant = createMessage(2, 'assistant')
    const reason: ReasoningSegment = {
      type: 'reasoning', segmentId: 'preview:step-a:reasoning:0', content: 'Reasoning', timestamp: 1
    }

    await renderScroller({
      displayMessages: [user],
      latestUserIndex: 0,
      shouldRenderPendingAssistant: true,
    })

    await act(async () => scrollerMocks.chatStore.setState({ preview: {
      message: { body: { role: 'assistant', content: 'Preview', segments: [reason] } } as MessageEntity
    } }))
    const shell = container.querySelector('[data-message-id="pending-assistant:chat-a"]')!
    const row = shell.querySelector('[data-testid="chat-message"]')!
    const detail = row.querySelector('[data-testid="reasoning-choice:step-a:reasoning:0"]')!
    expect(row.textContent).toContain('Preview')
    expect(detail).not.toBeNull()

    await renderScroller({
      displayMessages: [user, { ...assistant, body: {
        ...assistant.body, segments: [{ ...reason, segmentId: 'committed:step-a:reasoning:0' }]
      } }],
      latestUserIndex: 0,
      lastAssistantIndex: 1,
      hasCurrentTurnAssistant: true,
    })

    expect(container.querySelector('[data-message-id="2"]')).toBe(shell)
    expect(shell.querySelector('[data-testid="chat-message"]')).toBe(row)
    expect(row.querySelector('[data-testid="reasoning-choice:step-a:reasoning:0"]')).toBe(detail)
    expect(row.textContent).toContain('answer-2')
    expect(container.querySelectorAll('[data-testid="chat-message"]')).toHaveLength(2)
  })

  it('retains the latest explicit choice through preview promotion and merged reasoning', async () => {
    const user = createMessage(1, 'user')
    const assistant = createMessage(2, 'assistant')
    const withReasoning = (...ids: string[]): MessageEntity => ({
      ...assistant,
      body: {
        ...assistant.body,
        segments: ids.map(segmentId => ({ type: 'reasoning', segmentId, content: 'Same text', timestamp: 1 }))
      }
    })
    const preview = async (message: MessageEntity | null): Promise<void> => {
      await act(async () => scrollerMocks.chatStore.setState({ preview: { message } }))
    }
    const choice = (key: string): HTMLButtonElement => (
      container.querySelector<HTMLButtonElement>(`[data-testid="reasoning-choice:${key}"]`)!
    )
    const first = 'step-a:reasoning:0'
    const retry = 'step-b:reasoning:0'
    const later = 'step-c:reasoning:0'

    await renderScroller({ displayMessages: [user], latestUserIndex: 0, shouldRenderPendingAssistant: true })
    await preview(withReasoning(`preview:${first}`))
    await act(async () => choice(first).click())
    expect(choice(first).textContent).toBe('true')
    await preview(null)
    await preview(withReasoning(`preview:${retry}`))
    expect(choice(retry).textContent).toBe('undefined')
    await act(async () => choice(retry).click())
    await preview(null)

    await renderScroller({ displayMessages: [user, withReasoning(`committed:${retry}`)], latestUserIndex: 0,
      lastAssistantIndex: 1, hasCurrentTurnAssistant: true, previewRenderIndex: 1 })
    expect(choice(retry).textContent).toBe('true')

    await preview(withReasoning(`preview:${later}`))
    await act(async () => choice(later).click())
    await act(async () => choice(later).click())
    expect(choice(retry).textContent).toBe('true')
    expect(choice(later).textContent).toBe('false')
    await preview(null)
    await renderScroller({ displayMessages: [user, withReasoning(`committed:${retry}`, `committed:${later}`)],
      latestUserIndex: 0, lastAssistantIndex: 1, hasCurrentTurnAssistant: true })
    expect(choice(retry).textContent).toBe('false')
  })

  it('pauses bottom following for a reasoning drag or selection within this transcript', async () => {
    const user = createMessage(1, 'user')
    const assistant = createMessage(2, 'assistant')
    assistant.body.segments = [{
      type: 'reasoning', segmentId: 'committed:step-a:reasoning:0', content: 'Read this text', timestamp: 1
    }]
    await renderScroller({ displayMessages: [user, assistant] })
    const viewport = container.querySelector<HTMLElement>('[data-testid="message-scroller-viewport"]')!
    const reader = container.querySelector('[data-reasoning-reader]')!
    const selected = reader.querySelector('button')!
    const unrelated = container.querySelector('[data-testid="chat-message"][data-role="user"]')!
    const autoScroll = (): string | null | undefined => container.querySelector('[data-auto-scroll]')?.getAttribute('data-auto-scroll')
    const pointer = async (target: EventTarget, type: string, button = 0): Promise<void> => {
      await act(async () => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, button, isPrimary: true, pointerType: 'mouse', pointerId: 1
      })))
    }
    const select = async (element?: Element): Promise<void> => {
      await act(async () => {
        const selection = window.getSelection()!
        selection.removeAllRanges()
        if (element) {
          const range = document.createRange()
          range.selectNodeContents(element)
          selection.addRange(range)
        }
        document.dispatchEvent(new Event('selectionchange'))
      })
    }

    await select(unrelated)
    await pointer(unrelated, 'pointerdown')
    await pointer(reader, 'pointerdown', 2)
    expect(autoScroll()).toBe('true')
    await pointer(reader, 'pointerdown')
    expect(autoScroll()).toBe('false')
    await pointer(window, 'pointercancel')
    expect(autoScroll()).toBe('true')
    await pointer(reader, 'pointerdown')
    await select(selected)
    await pointer(window, 'pointerup')
    expect(autoScroll()).toBe('false')
    expect(viewport.style.overflowAnchor).toBe('none')
    await select()
    expect(autoScroll()).toBe('true')
    expect(viewport.style.overflowAnchor).toBe('')

    await select(selected)
    expect(autoScroll()).toBe('false')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="jump-to-latest"]')!.click())
    expect(autoScroll()).toBe('true')

    await select(selected)
    expect(autoScroll()).toBe('false')
    await act(async () => reader.parentElement?.setAttribute('inert', ''))
    expect(autoScroll()).toBe('true')
    await act(async () => reader.parentElement?.removeAttribute('inert'))
    await select(selected)
    expect(autoScroll()).toBe('false')
    await renderScroller({ chatUuid: 'chat-b', displayMessages: [user] })
    expect(autoScroll()).toBe('true')
  })
})
