import React, { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { MESSAGE_SOURCE } from '@shared/messages/messageSources'
import { useChatStore } from '@renderer/features/chat/state/chatStore'
import { useToolConfirmationStore } from '@renderer/features/chat/state/toolConfirmationStore'
import { useToolUserQuestionStore } from '@renderer/features/chat/state/toolUserQuestionStore'
import { ChatForkInProgressError } from '@renderer/features/chat/state/chatCoordinatorStore'
import useChatRun from '@renderer/features/chat/runtime/useChatRun'
import { useAppConfigStore } from '@renderer/infrastructure/config/appConfig'
import {
  AssistantMessageLayout
} from './AssistantMessageLayout'
import {
  mapAssistantMessageIncrementally,
  type AssistantMessageProjectionIdentity,
  type AssistantMessageProjectionCache
} from './model/assistantMessageProjectionCache'
import {
  extractAssistantRegeneratePayload,
  findLatestRegeneratableUserMessage,
  getAssistantCopyContent
} from './model/assistantMessageContent'
import { buildAssistantMessageFooterState } from './model/assistantMessageFooterState'
import { buildAssistantMessageShellState } from './model/assistantMessageShellState'
import { buildAssistantMessageTextPlaybackModel } from './model/assistantMessageTextPlayback'
import { projectCleanOutputStatus } from './model/cleanOutput'
import {
  buildAssistantMessageBodyModel,
  buildAssistantMessageFooterModel,
  buildAssistantMessageHeaderModel,
  buildAssistantMessageShellModel
} from './model/assistantMessageLayoutModels'
import type { CopyActionResult } from '../message-operations'

export interface AssistantMessageProps {
  index: number
  messageId?: number
  committedMessage?: ChatMessage
  pendingModel?: {
    model?: string
    modelRef?: ModelRef
  }
  tokenUsage?: ITokenUsage
  previewMessage?: ChatMessage
  isLatest: boolean
  animateOnMount?: boolean
  isHovered: boolean
  onHover: (hovered: boolean) => void
  onCopyClick: (content: string) => CopyActionResult | Promise<CopyActionResult>
  onTypingChange?: () => void
}

const AssistantMessageContainerComponent: React.FC<AssistantMessageProps> = memo(({
  index,
  messageId,
  committedMessage,
  pendingModel,
  tokenUsage,
  previewMessage,
  isLatest,
  animateOnMount,
  isHovered,
  onHover,
  onCopyClick,
  onTypingChange
}) => {
  const runPhase = useChatStore(state => state.runPhase)
  const messages = useChatStore(state => state.messages)
  const pendingUserMessage = useChatStore(state => state.pendingUserMessage
    && state.pendingUserMessage.chatUuid === state.currentChatUuid ? state.pendingUserMessage : null)
  const hasPendingUserMessage = Boolean(pendingUserMessage)
  const selectedModelRef = useChatStore(state => state.selectedModelRef)
  const forkCurrentChatFromMessage = useChatStore(state => state.forkCurrentChatFromMessage)
  const providerDefinitions = useAppConfigStore(state => state.providerDefinitions)
  const accounts = useAppConfigStore(state => state.accounts)
  const cleanOutput = useAppConfigStore(state => state.appConfig?.cleanOutput === true)
  const currentChatUuid = useChatStore(state => state.currentChatUuid)
  const waitingForApproval = useToolConfirmationStore(state => state.pendingRequests.some(request => request.chatUuid === currentChatUuid))
  const waitingForAnswer = useToolUserQuestionStore(state => state.pendingRequests.some(request => request.chatUuid === currentChatUuid))
  const { onSubmit: handleChatSubmit } = useChatRun()
  const isForkingRef = useRef(false)
  const projectionCacheRef = useRef<AssistantMessageProjectionCache | undefined>(undefined)

  const isRunBusy = runPhase !== 'idle'
  const isAssistantResponseActive = runPhase === 'submitting' || runPhase === 'streaming'
  const isStreaming = runPhase === 'streaming'
  const displayCommittedMessage = useMemo<ChatMessage>(() => (
    committedMessage ?? {
      role: 'assistant',
      source: 'stream_preview',
      model: pendingModel?.model,
      modelRef: pendingModel?.modelRef,
      content: '',
      segments: [],
      typewriterCompleted: false
    }
  ), [
    committedMessage,
    pendingModel?.model,
    pendingModel?.modelRef
  ])
  const projectionIdentity: AssistantMessageProjectionIdentity = messageId
    ?? committedMessage?.createdAt
    ?? `${index}:${committedMessage ? 'committed' : 'pending'}:${pendingModel?.modelRef?.accountId ?? pendingModel?.model ?? ''}`
  const latestUserIndex = useMemo(() => {
    if (!isLatest) return -1

    for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
      if (messages[messageIndex].body.role === 'user') {
        return messageIndex
      }
    }
    return -1
  }, [isLatest, messages])
  const isCurrentTurnResponse = !committedMessage
    || (!hasPendingUserMessage && (
      latestUserIndex >= 0
        ? index > latestUserIndex
        : messages.length === 0
    ))
  const isCurrentLiveResponse = isLatest && isCurrentTurnResponse && (
    isAssistantResponseActive
    || Boolean(previewMessage)
    || displayCommittedMessage.source === MESSAGE_SOURCE.STREAM_PREVIEW
  )
  // Both modes use the same turn start, including the preview-only window.
  const workStartedAt = isCurrentLiveResponse
    ? pendingUserMessage?.createdAt ?? messages[latestUserIndex]?.body.createdAt ?? displayCommittedMessage.createdAt
    : displayCommittedMessage.createdAt
  const presentationModeRef = useRef<{
    identity: AssistantMessageProjectionIdentity
    animateOnMount: boolean
  } | null>(null)

  if (presentationModeRef.current?.identity !== projectionIdentity) {
    presentationModeRef.current = {
      identity: projectionIdentity,
      animateOnMount: isCurrentLiveResponse
    }
  } else if (isCurrentLiveResponse) {
    presentationModeRef.current.animateOnMount = true
  }

  const shouldAnimateOnMount = animateOnMount ?? presentationModeRef.current.animateOnMount

  const projectionCache = useMemo(() => {
    return mapAssistantMessageIncrementally({
      committedMessage: displayCommittedMessage,
      previewMessage
    }, {
      isLatest,
      isStreaming,
      providerDefinitions,
      accounts
    }, projectionCacheRef.current, projectionIdentity)
  }, [
    displayCommittedMessage,
    previewMessage,
    isLatest,
    isStreaming,
    providerDefinitions,
    accounts,
    projectionIdentity
  ])
  useLayoutEffect(() => {
    projectionCacheRef.current = projectionCache
  }, [projectionCache])
  const renderState = projectionCache.renderState

  const shellState = useMemo(() => buildAssistantMessageShellState({
    committedMessage: displayCommittedMessage,
    previewMessage,
    isLatest,
    isResponseActive: isAssistantResponseActive
  }), [
    displayCommittedMessage,
    previewMessage,
    isLatest,
    isAssistantResponseActive
  ])

  const footerState = useMemo(() => buildAssistantMessageFooterState({
    committedMessage: displayCommittedMessage,
    messageId,
    isLatest,
    isOverlayPreview: renderState.transcript.isOverlayPreview
  }), [
    displayCommittedMessage,
    messageId,
    isLatest,
    renderState.transcript.isOverlayPreview
  ])

  const textPlayback = useMemo(() => buildAssistantMessageTextPlaybackModel({
    committedMessage: displayCommittedMessage,
    previewMessage
  }, renderState.transcript.textItems), [
    displayCommittedMessage,
    previewMessage,
    renderState.transcript.textItems
  ])
  const copyContentRef = useRef(getAssistantCopyContent(previewMessage ?? displayCommittedMessage))
  copyContentRef.current = getAssistantCopyContent(previewMessage ?? displayCommittedMessage)

  const handleRegenerate = useCallback(() => {
    if (isRunBusy) {
      toast.warning('Please wait for current response to finish')
      return
    }
    if (!selectedModelRef) {
      toast.warning('Please select a model')
      return
    }

    const lastUserMessage = findLatestRegeneratableUserMessage(messages)
    if (!lastUserMessage) {
      toast.warning('No user message available to regenerate')
      return
    }

    const payload = extractAssistantRegeneratePayload(lastUserMessage)
    if (!payload) {
      toast.warning('Last user message has no valid content to regenerate')
      return
    }

    void handleChatSubmit(payload.text, payload.images, {
      ...(payload.textAttachments?.length ? { textAttachments: payload.textAttachments } : {})
    })
  }, [handleChatSubmit, isRunBusy, messages, selectedModelRef])

  const handleCopy = useCallback((): CopyActionResult | Promise<CopyActionResult> => {
    return onCopyClick(copyContentRef.current)
  }, [onCopyClick])

  const handleEdit = useCallback(() => {
    console.log('Edit assistant message:', index)
  }, [index])

  const handleBranch = useCallback(() => {
    if (isRunBusy) {
      toast.warning('Please wait for current response to finish')
      return
    }
    if (messageId == null || isForkingRef.current) {
      return
    }

    isForkingRef.current = true
    void forkCurrentChatFromMessage(messageId)
      .then(() => {
        toast.success('Chat branch created')
      })
      .catch((error: unknown) => {
        if (error instanceof ChatForkInProgressError) {
          toast.warning(error.message)
          return
        }
        console.error('[ChatBranch] Failed to create branch', error)
        toast.error('Failed to create chat branch')
      })
      .finally(() => {
        isForkingRef.current = false
      })
  }, [forkCurrentChatFromMessage, isRunBusy, messageId])

  const shellModel = useMemo(() => buildAssistantMessageShellModel({
    index,
    isLatest,
    animateOnMount: shouldAnimateOnMount,
    onHover
  }), [
    index,
    isLatest,
    shouldAnimateOnMount,
    onHover
  ])

  const headerModel = useMemo(() => buildAssistantMessageHeaderModel({
    headerProjection: {
      badgeModel: renderState.header.badgeModel,
      modelProvider: renderState.header.modelProvider
    },
    badgeAnimate: isAssistantResponseActive && isLatest
  }), [
    renderState.header.badgeModel,
    renderState.header.modelProvider,
    isAssistantResponseActive,
    isLatest
  ])

  const bodyModel = useMemo(() => ({
    ...buildAssistantMessageBodyModel({
      index,
      isLatest,
      animateOnMount: shouldAnimateOnMount,
      onTypingChange,
      transcriptProjection: renderState.transcript,
      textPlayback
    }),
    cleanOutput,
    cleanOutputActive: isLatest && isCurrentTurnResponse && ['submitting', 'streaming', 'cancelling'].includes(runPhase),
    cleanOutputStatus: projectCleanOutputStatus(renderState.transcript,
      runPhase === 'cancelling' ? 'cancelling' : waitingForApproval ? 'approval' : waitingForAnswer ? 'question' : undefined),
    workStatus: isLatest && isCurrentTurnResponse && ['submitting', 'streaming', 'cancelling'].includes(runPhase)
      ? 'running' as const
      : displayCommittedMessage.workStatus === 'running' ? 'incomplete' as const : displayCommittedMessage.workStatus,
    workStartedAt,
    workEndedAt: displayCommittedMessage.workEndedAt
  }), [
    index,
    isLatest,
    shouldAnimateOnMount,
    onTypingChange,
    renderState.transcript,
    textPlayback,
    cleanOutput,
    waitingForApproval,
    waitingForAnswer,
    isCurrentTurnResponse,
    runPhase,
    displayCommittedMessage.workStatus,
    workStartedAt,
    displayCommittedMessage.workEndedAt
  ])

  const footerModel = useMemo(() => buildAssistantMessageFooterModel({
    committedMessage: displayCommittedMessage,
    tokenUsage,
    isHovered,
    footerState,
    onCopyClick: handleCopy,
    onRegenerateClick: handleRegenerate,
    onBranchClick: handleBranch,
    onEditClick: handleEdit
  }), [
    displayCommittedMessage.createdAt,
    displayCommittedMessage.workStatus,
    tokenUsage,
    isHovered,
    footerState,
    handleCopy,
    handleRegenerate,
    handleBranch,
    handleEdit
  ])

  if (!shellState.shouldRender && !(cleanOutput && committedMessage)) {
    return null
  }

  const hasCommittedText = renderState.transcript.textItems.some(item =>
    item.layer === 'committed' && item.segment.content.trim()
  )
  const hideOperations = cleanOutput
    ? bodyModel.cleanOutputActive
    : bodyModel.workStatus === 'running' && !hasCommittedText

  return (
    <AssistantMessageLayout
      shell={shellModel}
      header={headerModel}
      body={bodyModel}
      footer={hideOperations ? { ...footerModel, showOperations: false } : footerModel}
    />
  )
})

export const AssistantMessageContainer = AssistantMessageContainerComponent
