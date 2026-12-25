/* eslint-disable react/display-name, react/prop-types */
import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@renderer/shared/components/ui/message-scroller';
import ChatMessageComponent from '@renderer/features/chat/message/ChatMessageComponent';
import { ReasoningDisclosureProvider } from '@renderer/features/chat/message/assistant-message/ReasoningDisclosureContext';
import { useChatStore } from '@renderer/features/chat/state/chatStore';
import {
  HIDDEN_MESSAGE_SOURCES,
  MESSAGE_SOURCE,
} from '@shared/messages/messageSources';
import type { ChatRunScrollHint } from '@renderer/features/chat/state/chatRunUiStore';
import { cn } from '@renderer/shared/lib/utils';

const CHAT_SCROLL_EDGE_THRESHOLD_PX = 80;
const CHAT_SCROLL_PREVIOUS_ITEM_PEEK_PX = 24;
const PENDING_USER_MESSAGE_ID = -1;
const TRANSCRIPT_COLUMN_CLASS = 'mx-auto w-full max-w-[46rem]';
const REASONING_READER = '[data-reasoning-reader]';

export type PendingAssistantModel = {
  model?: string;
  modelRef?: ModelRef;
};

export type ChatTranscriptItem =
  | {
      type: 'message';
      key: string;
      messageId: string;
      message: MessageEntity;
      messageIndex: number;
      scrollAnchor: boolean;
      forceVisible: boolean;
    }
  | {
      type: 'pending-assistant';
      key: string;
      messageId: string;
      messageIndex: number;
      scrollAnchor: false;
      forceVisible: true;
    };

export function getChatMessageScrollerId(
  message: MessageEntity,
  index: number,
  chatUuid?: string,
): string {
  if (
    message.id !== undefined &&
    message.id !== null &&
    message.id !== PENDING_USER_MESSAGE_ID
  ) {
    return String(message.id);
  }

  return `pending-user:${chatUuid ?? 'empty'}:${index}`;
}

export function getPendingAssistantScrollerId(chatUuid?: string): string {
  return `pending-assistant:${chatUuid ?? 'empty'}`;
}

function getAssistantTurnKey(
  chatUuid: string | undefined,
  latestUserMessage: MessageEntity | undefined,
  latestUserIndex: number,
): string {
  const userIdentity = latestUserMessage?.id ?? latestUserIndex;
  return `assistant-turn:${chatUuid ?? 'empty'}:${userIdentity}`;
}

export function buildChatTranscriptItems({
  chatUuid,
  displayMessages,
  latestUserIndex,
  lastAssistantIndex,
  hasCurrentTurnAssistant,
  shouldRenderPendingAssistant,
}: {
  chatUuid?: string;
  displayMessages: MessageEntity[];
  latestUserIndex: number;
  lastAssistantIndex: number;
  hasCurrentTurnAssistant: boolean;
  shouldRenderPendingAssistant: boolean;
}): ChatTranscriptItem[] {
  const latestUserMessage =
    latestUserIndex >= 0 ? displayMessages[latestUserIndex] : undefined;
  const assistantTurnKey = getAssistantTurnKey(
    chatUuid,
    latestUserMessage,
    latestUserIndex,
  );

  const visibleMessages = displayMessages
    .map((message, messageIndex) => ({ message, messageIndex }))
    .filter(
      ({ message }) =>
        (message.body.role === 'user' || message.body.role === 'assistant') &&
        (!message.body.source ||
          !HIDDEN_MESSAGE_SOURCES.has(message.body.source)),
    );
  const items: ChatTranscriptItem[] = visibleMessages.map(
    ({ message, messageIndex }) => {
      const messageId = getChatMessageScrollerId(
        message,
        messageIndex,
        chatUuid,
      );
      const isCurrentAssistant =
        message.body.role === 'assistant' &&
        hasCurrentTurnAssistant &&
        messageIndex === lastAssistantIndex;

      const isUserAnchor =
        message.body.role === 'user' &&
        message.body.source !== MESSAGE_SOURCE.SCHEDULE;

      return {
        type: 'message',
        key: isCurrentAssistant
          ? assistantTurnKey
          : message.id !== undefined && message.id !== null
            ? `message:${message.id}`
            : messageId,
        messageId,
        message,
        messageIndex,
        scrollAnchor: isUserAnchor,
        forceVisible:
          messageIndex === latestUserIndex ||
          messageIndex === lastAssistantIndex ||
          (message.body.role === 'user' &&
            message.id === PENDING_USER_MESSAGE_ID) ||
          isCurrentAssistant,
      };
    },
  );

  if (shouldRenderPendingAssistant) {
    items.push({
      type: 'pending-assistant',
      key: assistantTurnKey,
      messageId: getPendingAssistantScrollerId(chatUuid),
      messageIndex: displayMessages.length,
      scrollAnchor: false,
      forceVisible: true,
    });
  }

  return items;
}

function getHintKey(hint: ChatRunScrollHint): string {
  switch (hint.type) {
    case 'conversation-switch':
      return `${hint.type}:${hint.chatUuid ?? 'empty'}:${hint.index}:${hint.align}`;
    case 'user-sent':
      return `${hint.type}:${hint.chatUuid ?? 'empty'}:${hint.messageId ?? 'latest'}`;
    case 'search-result':
      return `${hint.type}:${hint.chatUuid ?? 'empty'}:${hint.messageId}`;
    default:
      return 'none';
  }
}

function findMessageItem(
  items: readonly ChatTranscriptItem[],
  messageId: number | undefined,
): ChatTranscriptItem | undefined {
  if (messageId === undefined) {
    return undefined;
  }

  const targetId = String(messageId);
  return items.find(
    (item) => item.type === 'message' && item.messageId === targetId,
  );
}

function findElementByMessageId(
  root: HTMLElement | null,
  messageId: string,
): HTMLElement | null {
  if (!root) return null;

  for (const element of root.querySelectorAll<HTMLElement>(
    '[data-message-id]',
  )) {
    if (element.dataset.messageId === messageId) {
      return element;
    }
  }

  return null;
}

const ChatMessageRow: React.FC<{
  messageIndex: number;
  message?: MessageEntity;
  pendingAssistantModel?: PendingAssistantModel;
  hasPreview: boolean;
  lastAssistantIndex: number;
  lastMessageIndex: number;
}> = memo(
  ({
    messageIndex,
    message,
    pendingAssistantModel,
    hasPreview,
    lastAssistantIndex,
    lastMessageIndex,
  }) => {
    const previewMessage = useChatStore((state) =>
      hasPreview ? state.preview.message?.body : undefined,
    );
    const isLatest = !message || (
      message.body.role === 'assistant'
        ? messageIndex === lastAssistantIndex
        : messageIndex === lastMessageIndex
    );

    return (
      <ChatMessageComponent
        messageId={message?.id}
        message={message?.body}
        pendingAssistantModel={pendingAssistantModel}
        tokenUsage={message?.tokenUsage}
        previewMessage={previewMessage}
        index={messageIndex}
        isLatest={isLatest}
        isPending={message?.id === PENDING_USER_MESSAGE_ID}
      />
    );
  },
);

export interface ChatTranscriptScrollerProps {
  chatUuid?: string;
  displayMessages: MessageEntity[];
  previewRenderIndex: number;
  lastAssistantIndex: number;
  lastMessageIndex: number;
  latestUserIndex: number;
  hasCurrentTurnAssistant: boolean;
  shouldRenderPendingAssistant: boolean;
  pendingAssistantModel: PendingAssistantModel;
  topOcclusionPx: number;
  bottomOcclusionPx?: number;
  isRunStreaming: boolean;
}

interface ChatTranscriptScrollerBodyProps extends ChatTranscriptScrollerProps {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  readerPaused: boolean;
  onReaderPointerDown: React.PointerEventHandler<HTMLDivElement>;
  resumeAutoScroll: () => void;
}

const ChatTranscriptScrollerBody: React.FC<ChatTranscriptScrollerBodyProps> = ({
  chatUuid,
  displayMessages,
  previewRenderIndex,
  lastAssistantIndex,
  lastMessageIndex,
  latestUserIndex,
  hasCurrentTurnAssistant,
  shouldRenderPendingAssistant,
  pendingAssistantModel,
  topOcclusionPx,
  bottomOcclusionPx = 0,
  isRunStreaming,
  viewportRef,
  readerPaused,
  onReaderPointerDown,
  resumeAutoScroll,
}) => {
  const scrollHint = useChatStore((state) => state.scrollHint);
  const clearScrollHint = useChatStore((state) => state.clearScrollHint);
  const consumedHintRef = useRef<string | null>(null);
  const { scrollToMessage } = useMessageScroller();

  const items = useMemo(
    () =>
      buildChatTranscriptItems({
        chatUuid,
        displayMessages,
        latestUserIndex,
        lastAssistantIndex,
        hasCurrentTurnAssistant,
        shouldRenderPendingAssistant,
      }),
    [
      chatUuid,
      displayMessages,
      hasCurrentTurnAssistant,
      lastAssistantIndex,
      latestUserIndex,
      shouldRenderPendingAssistant,
    ],
  );

  const searchTargetId =
    scrollHint.type === 'search-result' &&
    scrollHint.chatUuid === (chatUuid ?? null)
      ? String(scrollHint.messageId)
      : null;

  const itemsWithSearchTarget = useMemo(() => {
    if (!searchTargetId) return items;
    return items.map((item) =>
      item.type === 'message' && item.messageId === searchTargetId
        ? { ...item, forceVisible: true }
        : item,
    );
  }, [items, searchTargetId]);

  const findHintTarget = useCallback(
    (hint: ChatRunScrollHint): ChatTranscriptItem | undefined => {
      if (hint.type === 'conversation-switch') {
        const indexedMessage = displayMessages[hint.index];
        if (!indexedMessage) return undefined;
        return items.find(
          (item) => item.type === 'message' && item.message === indexedMessage,
        );
      }

      if (hint.type === 'user-sent') {
        return (
          findMessageItem(items, hint.messageId) ??
          items
            .slice()
            .reverse()
            .find(
              (item) =>
                item.type === 'message' && item.message.body.role === 'user',
            )
        );
      }

      if (hint.type === 'search-result') {
        return findMessageItem(items, hint.messageId);
      }

      return undefined;
    },
    [displayMessages, items],
  );

  useLayoutEffect(() => {
    if (scrollHint.type === 'none') {
      consumedHintRef.current = null;
      return;
    }
    if (scrollHint.chatUuid !== (chatUuid ?? null)) return;

    const hintKey = getHintKey(scrollHint);
    if (consumedHintRef.current === hintKey) return;

    const target = findHintTarget(scrollHint);
    if (!target) return;

    consumedHintRef.current = hintKey;

    if (scrollHint.type === 'user-sent') {
      clearScrollHint();
      return;
    }

    const didRequestScroll = scrollToMessage(target.messageId, {
      align:
        scrollHint.type === 'conversation-switch' ? scrollHint.align : 'start',
      behavior: 'auto',
      scrollMargin: topOcclusionPx,
    });

    if (scrollHint.type === 'conversation-switch' && scrollHint.viewportOffset !== undefined) {
      const viewport = viewportRef.current;
      const anchor = findElementByMessageId(viewport, target.messageId);
      if (viewport && anchor) {
        viewport.scrollTop += anchor.getBoundingClientRect().top
          - viewport.getBoundingClientRect().top - scrollHint.viewportOffset;
      }
    }

    if (scrollHint.type === 'search-result' && didRequestScroll) {
      window.requestAnimationFrame(() => {
        const targetElement = findElementByMessageId(
          viewportRef.current,
          target.messageId,
        );
        if (!targetElement) return;
        targetElement.style.scrollMarginBlockStart = `${topOcclusionPx}px`;
        targetElement.scrollIntoView?.({ block: 'start', behavior: 'auto' });
      });
    }

    clearScrollHint();
  }, [
    chatUuid,
    clearScrollHint,
    findHintTarget,
    scrollHint,
    scrollToMessage,
    topOcclusionPx,
    viewportRef,
  ]);

  const handleJumpToLatestClick = useCallback(() => {
    resumeAutoScroll();
    // Read at click time so scrolling does not subscribe the entire transcript to tokens.
    const previewMessage = useChatStore.getState().preview.message;
    const lastAssistantMessage = shouldRenderPendingAssistant
      ? previewMessage
      : previewMessage && previewRenderIndex === lastAssistantIndex
        ? previewMessage
        : displayMessages[lastAssistantIndex];
    const typewriterCompleted = Boolean(
      lastAssistantMessage?.body?.typewriterCompleted,
    );
    const segments = lastAssistantMessage?.body?.segments ?? [];
    const hasSegments = Array.isArray(segments) && segments.length > 0;
    const shouldSkipTypewriter =
      !lastAssistantMessage || typewriterCompleted || !hasSegments;

    if (!isRunStreaming && lastAssistantMessage && !shouldSkipTypewriter) {
      const updatedMessage: MessageEntity = {
        ...lastAssistantMessage,
        body: {
          ...lastAssistantMessage.body,
          typewriterCompleted: true,
        },
      };
      useChatStore.getState().upsertMessage(updatedMessage);
      if (updatedMessage.id) {
        void useChatStore.getState().patchMessageUiState(updatedMessage.id, {
          typewriterCompleted: true,
        });
      }
    }
  }, [
    displayMessages,
    isRunStreaming,
    lastAssistantIndex,
    previewRenderIndex,
    resumeAutoScroll,
    shouldRenderPendingAssistant,
  ]);

  return (
    <MessageScroller className="h-full">
      <MessageScrollerViewport
        ref={viewportRef}
        onPointerDownCapture={onReaderPointerDown}
        data-testid="message-scroller-viewport"
        aria-label="Chat messages"
        style={{
          scrollPaddingBlockEnd: bottomOcclusionPx + 12,
          overflowAnchor: readerPaused ? 'none' : undefined,
        }}
      >
        <MessageScrollerContent
          className={cn(TRANSCRIPT_COLUMN_CLASS, 'gap-2')}
          style={{ paddingBlockStart: topOcclusionPx, paddingBlockEnd: bottomOcclusionPx + 12 }}
        >
          {itemsWithSearchTarget.map((item) => {
            const message = item.type === 'message' ? item.message : undefined;
            const isCurrentAssistant = !message || (
              hasCurrentTurnAssistant && message.body.role === 'assistant' && item.messageIndex === lastAssistantIndex
            );
            const row = (
              <ChatMessageRow
                messageIndex={item.messageIndex}
                message={message}
                pendingAssistantModel={message ? undefined : pendingAssistantModel}
                hasPreview={!message || previewRenderIndex === item.messageIndex}
                lastAssistantIndex={lastAssistantIndex}
                lastMessageIndex={lastMessageIndex}
              />
            );

            return (
              <MessageScrollerItem
                key={item.key}
                messageId={item.messageId}
                scrollAnchor={item.scrollAnchor}
                data-testid="message-scroller-item"
                data-message-role={message?.body.role ?? 'assistant'}
                style={{
                  contentVisibility: item.forceVisible ? 'visible' : undefined,
                  scrollMarginBlockStart: `${topOcclusionPx}px`,
                }}
              >
                {isCurrentAssistant ? <ReasoningDisclosureProvider>{row}</ReasoningDisclosureProvider> : row}
              </MessageScrollerItem>
            );
          })}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton
        onClick={handleJumpToLatestClick}
        style={{ bottom: bottomOcclusionPx + 16 }}
      />
    </MessageScroller>
  );
};

const ChatTranscriptScrollerForChat: React.FC<ChatTranscriptScrollerProps> = (props) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const readerPointer = useRef<{ id: number; reader: Element } | null>(null);
  const [paused, setPaused] = useState(false);

  const syncReaderPause = useCallback((): void => {
    const viewport = viewportRef.current;
    const reader = readerPointer.current?.reader;
    if (reader && viewport?.contains(reader) && !reader.closest('[inert]')) return;

    readerPointer.current = null;
    const selection = window.getSelection();
    if (!viewport || !selection || selection.isCollapsed || !selection.rangeCount) {
      setPaused(false);
      return;
    }

    const range = selection.getRangeAt(0);
    setPaused(Array.from(viewport.querySelectorAll(REASONING_READER)).some(
      (reader) => !reader.closest('[inert]') && range.intersectsNode(reader),
    ));
  }, []);

  useEffect(() => {
    const release = (event: PointerEvent): void => {
      if (readerPointer.current?.id !== event.pointerId) return;
      readerPointer.current = null;
      syncReaderPause();
    };
    const releaseOnBlur = (): void => {
      readerPointer.current = null;
      syncReaderPause();
    };
    document.addEventListener('selectionchange', syncReaderPause);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', releaseOnBlur);
    return (): void => {
      document.removeEventListener('selectionchange', syncReaderPause);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', releaseOnBlur);
    };
  }, [syncReaderPause]);

  useEffect(() => {
    if (!paused || !viewportRef.current || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(syncReaderPause);
    observer.observe(viewportRef.current, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['inert'],
    });
    return (): void => observer.disconnect();
  }, [paused, syncReaderPause]);

  const onReaderPointerDown = useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    const reader = event.target.closest(REASONING_READER);
    if (!reader || reader.closest('[inert]')) return;
    readerPointer.current = { id: event.pointerId, reader };
    setPaused(true);
  }, []);

  const resumeAutoScroll = useCallback((): void => {
    if (!paused) return;
    readerPointer.current = null;
    // The primitive determines whether to follow when its click handler continues.
    flushSync(() => setPaused(false));
  }, [paused]);

  return (
    <MessageScrollerProvider
      autoScroll={!paused}
      defaultScrollPosition="end"
      scrollEdgeThreshold={CHAT_SCROLL_EDGE_THRESHOLD_PX}
      scrollPreviousItemPeek={CHAT_SCROLL_PREVIOUS_ITEM_PEEK_PX}
      scrollMargin={props.topOcclusionPx}
    >
      <ChatTranscriptScrollerBody
        {...props}
        viewportRef={viewportRef}
        readerPaused={paused}
        onReaderPointerDown={onReaderPointerDown}
        resumeAutoScroll={resumeAutoScroll}
      />
    </MessageScrollerProvider>
  );
};

const ChatTranscriptScroller: React.FC<ChatTranscriptScrollerProps> = (props) => (
  <ChatTranscriptScrollerForChat key={props.chatUuid ?? 'empty-chat'} {...props} />
);

export default ChatTranscriptScroller;
