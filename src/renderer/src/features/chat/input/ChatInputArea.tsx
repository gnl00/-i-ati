import { shouldAttachPastedText } from '@shared/chat/textAttachments'
import { getInitialComposerDraft, registerComposerCapture } from './composerHandoff'
import { TextAttachmentList } from './TextAttachmentList'
import ChatImageGallery from '@renderer/features/chat/shell/ChatImageGallery'
import useChatRun, { getActiveChatRunIdentity } from '@renderer/features/chat/runtime/useChatRun'
import { useSlashCommands, type SlashCommand } from '@renderer/features/chat/input/useSlashCommands'
import { useSkillActivation } from './useSkillActivation'
import { parseStandaloneSkillCommand } from './skillCommand'
import { ActiveSkillsSlot } from './ActiveSkillsSlot'
import { useMcpConnection } from '@renderer/features/settings'
import { cn } from '@renderer/shared/lib/utils'
import { useChatStore } from '@renderer/features/chat/state/chatStore'
import { useAppConfigStore } from '@renderer/infrastructure/config/appConfig'
import React, { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  getEffectiveThinkingLevel,
  getRequestAdapterThinkingCapability,
  toUnifiedRequestThinkingOption
} from '@shared/plugins/requestAdapterThinking'
import { CustomCaretOverlay, CustomCaretRef } from '../common/CustomCaretOverlay'
import CommandPalette from './CommandPalette'
import ChatInputToolbar from './ChatInputToolbar'
import ChatInputActions from './ChatInputActions'
import SharedPromptSurface from './SharedPromptSurface'
import { QueuedMessageRail } from './QueuedMessageRail'
import { invokeCheckIsDirectory } from '@renderer/infrastructure/ipc'
import { RUN_STEERING_LIMITS, type RunSteerResult } from '@shared/run/steering-events'
import { v4 as uuidv4 } from 'uuid'
import {
  isSubmissionBlocked,
  shouldQueueSubmission as getShouldQueueSubmission,
  type QueuedChatMessage,
  type QueuedChatMessagePayload
} from './queuePolicy'
import {
  EMPTY_CHAT_INPUT_QUEUE_OWNER,
  getChatInputQueueKey,
  selectQueuedPayloadForFlush,
  useChatInputQueueStore,
  type ChatInputQueueScope
} from './chatInputQueueStore'
import { useToolUserQuestionStore } from '@renderer/features/chat/state/toolUserQuestionStore'

interface ChatInputAreaProps {
  onMessagesUpdate?: () => void
  welcomeVisualMode?: boolean
  onWelcomeFocusStateChange?: (focused: boolean) => void
}

export interface ChatInputAreaHandle {
  fillInput: (text: string) => void
}

function getSteerRejectionMessage(reason: RunSteerResult['reason']): string {
  switch (reason) {
    case 'queue_full':
      return 'The current run insert queue is full'
    case 'payload_too_large':
      return 'Queued message is too large. Edit or remove it'
    case 'invalid_request':
      return 'Queued message is invalid. Edit or remove it'
    case 'chat_mismatch':
      return 'The active run belongs to another chat'
    case 'run_not_found':
    case 'run_finished':
    default:
      return 'The current run has already finished'
  }
}

const ChatInputArea = React.forwardRef<ChatInputAreaHandle, ChatInputAreaProps>(({
  onMessagesUpdate,
  welcomeVisualMode = false,
  onWelcomeFocusStateChange,
}, ref) => {
  // Use Zustand selectors to avoid unnecessary re-renders
  // Only subscribe to specific state slices instead of the entire store
  const imageSrcBase64List = useChatStore(state => state.imageSrcBase64List)
  const setImageSrcBase64List = useChatStore(state => state.setImageSrcBase64List)
  const runPhase = useChatStore(state => state.runPhase)
  const postRunJobs = useChatStore(state => state.postRunJobs)
  const messages = useChatStore(state => state.messages)
  const currentChatUuid = useChatStore(state => state.currentChatUuid)
  const selectedModelRef = useChatStore(state => state.selectedModelRef)
  const selectedThinkingLevel = useChatStore(state => state.selectedThinkingLevel)
  const permissionApprovalMode = useChatStore(state => state.permissionApprovalMode)
  const setSelectedModelRef = useChatStore(state => state.setSelectedModelRef)
  const setSelectedThinkingLevel = useChatStore(state => state.setSelectedThinkingLevel)
  const setPermissionApprovalMode = useChatStore(state => state.setPermissionApprovalMode)
  const ensureSelectedModelRef = useChatStore(state => state.ensureSelectedModelRef)
  const editUserInstructionDraft = useChatStore(state => state.editUserInstructionDraft)
  const hasPendingUserQuestion = useToolUserQuestionStore(state => state.pendingRequests.length > 0)

  const {
    mainModel,
    getModelOptions,
    resolveModelRef,
    providersRevision,
    plugins,
    mcpServerConfig,
  } = useAppConfigStore()

  const modelOptions = useMemo(() => {
    return getModelOptions()
  }, [getModelOptions, providersRevision])

  const selectedModel = useMemo(() => {
    return resolveModelRef(selectedModelRef ?? mainModel)
  }, [mainModel, providersRevision, resolveModelRef, selectedModelRef])
  const thinkingCapability = useMemo(() => {
    if (!selectedModel) {
      return undefined
    }

    return getRequestAdapterThinkingCapability({
      plugins,
      pluginId: selectedModel.definition.adapterPluginId,
      baseUrl: selectedModel.account.apiUrl,
      modelId: selectedModel.model.id,
      payloadExtensions: selectedModel.definition.payloadExtensions
    })
  }, [plugins, selectedModel])
  const effectiveThinkingLevel = getEffectiveThinkingLevel(
    selectedModel?.model,
    thinkingCapability,
    selectedThinkingLevel
  )

  useEffect(() => {
    if (!effectiveThinkingLevel) {
      if (selectedThinkingLevel) {
        setSelectedThinkingLevel(undefined)
      }
      return
    }

    if (selectedThinkingLevel !== effectiveThinkingLevel) {
      setSelectedThinkingLevel(effectiveThinkingLevel)
    }
  }, [effectiveThinkingLevel, selectedThinkingLevel, setSelectedThinkingLevel])

  useEffect(() => {
    if (!selectedModel) {
      ensureSelectedModelRef()
    }
  }, [ensureSelectedModelRef, selectedModel, modelOptions.length, mainModel])

  // Use MCP connection hook
  const {
    syncWithConfig: syncMcpRuntimeWithConfig,
    hydrateFromRuntime: hydrateMcpRuntime
  } = useMcpConnection()

  useEffect(() => {
    void hydrateMcpRuntime()
  }, [hydrateMcpRuntime])

  useEffect(() => {
    void syncMcpRuntimeWithConfig(mcpServerConfig)
  }, [mcpServerConfig, syncMcpRuntimeWithConfig])

  const activeRunIdentity = getActiveChatRunIdentity(currentChatUuid)
  const queueScope = useMemo<ChatInputQueueScope>(() => ({
    chatUuid: currentChatUuid,
    submissionId: activeRunIdentity?.submissionId ?? null
  }), [activeRunIdentity?.submissionId, currentChatUuid])
  const queueKey = getChatInputQueueKey(queueScope)
  const queueOwner = useChatInputQueueStore(state => (
    state.owners[queueKey] ?? EMPTY_CHAT_INPUT_QUEUE_OWNER
  ))
  const queuedMessages = queueOwner.messages
  const queuePaused = queueOwner.paused
  const editingQueue = Boolean(queueOwner.editingMessage)
  const setQueuedMessages = useCallback((update: React.SetStateAction<QueuedChatMessage[]>) => {
    useChatInputQueueStore.getState().setMessages(queueScope, update)
  }, [queueScope])
  const setQueuePaused = useCallback((paused: boolean) => {
    useChatInputQueueStore.getState().setPaused(queueScope, paused)
  }, [queueScope])

  const [restoredDraft] = useState(getInitialComposerDraft)
  const [inputContent, setInputContentState] = useState(restoredDraft?.text ?? '')
  const inputValueRef = useRef(inputContent)
  const [textAttachments, setTextAttachments] = useState<TextAttachment[]>(restoredDraft?.attachments ?? [])
  const pastePositions = useRef(new Map<string, number>(restoredDraft?.pastePositions))
  const pasteNumber = useRef(0)
  const pendingImageReads = useRef(0)
  const setInputContent = useCallback((value: string) => {
    const previous = inputValueRef.current
    let prefix = 0
    while (prefix < value.length && prefix < previous.length && value[prefix] === previous[prefix]) prefix++
    let suffix = 0
    while (suffix < value.length - prefix && suffix < previous.length - prefix && value[value.length - suffix - 1] === previous[previous.length - suffix - 1]) suffix++
    const oldEnd = previous.length - suffix
    for (const [id, position] of pastePositions.current) {
      pastePositions.current.set(id, position > oldEnd ? position + value.length - previous.length : position >= prefix ? value.length - suffix : position)
    }
    inputValueRef.current = value
    setInputContentState(value)
  }, [])
  const latestDraft = useRef({ inputContent, textAttachments, imageSrcBase64List })
  latestDraft.current = { inputContent, textAttachments, imageSrcBase64List }
  const [isDragging, setIsDragging] = useState<boolean>(false)
  const [workspacePathToSelect, setWorkspacePathToSelect] = useState<string | null>(null)
  const [modelMenuCollisionBoundary, setModelMenuCollisionBoundary] = useState<HTMLElement | null>(null)
  const [isWelcomeFocused, setIsWelcomeFocused] = useState<boolean>(false)
  const [isWelcomePopoverOpen, setIsWelcomePopoverOpen] = useState<boolean>(false)
  const [isWelcomeInteractionHeld, setIsWelcomeInteractionHeld] = useState<boolean>(false)

  // Textarea ref
  const rootRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [manualInputHeight, setManualInputHeight] = useState<number | null>(null)
  const inputResizeDrag = useRef<{ pointerId: number; y: number; height: number } | null>(null)
  const resizeInput = (height: number): void => {
    setManualInputHeight(Math.max(96, Math.min(height, window.innerHeight * 0.6)))
  }

  // Custom Caret Ref
  const caretOverlayRef = useRef<CustomCaretRef>(null)
  const queueTimerRef = useRef<number | null>(null)
  const welcomeInteractionReleaseFrameRef = useRef<number | null>(null)
  const queueFlushingRef = useRef(false)
  const isComposingRef = useRef(false)
  const previousQueueKeyRef = useRef(queueKey)
  const activeQueueKeyRef = useRef(queueKey)
  activeQueueKeyRef.current = queueKey
  const skillCreatedChatUuidRef = useRef<string | null>(null)
  const skillInputBusyRef = useRef(false)
  const onSkillChatCreated = useCallback((chatUuid: string) => {
    skillCreatedChatUuidRef.current = chatUuid
  }, [])
  const {
    skills,
    activeSkills,
    loading: skillsLoading,
    loadError: skillsLoadError,
    refreshSkills,
    activateSkill,
    deactivateSkill,
    isUpdatingSkills
  } = useSkillActivation({ onChatCreated: onSkillChatCreated })

  React.useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (restoredDraft?.focused) textarea?.focus({ preventScroll: true })
    if (restoredDraft?.selection) textarea?.setSelectionRange(...restoredDraft.selection)
  }, [restoredDraft])

  React.useLayoutEffect(() => {
    if (!window.electron?.managedSlot) return
    return registerComposerCapture(() => {
      if (isComposingRef.current || pendingImageReads.current || skillInputBusyRef.current || isUpdatingSkills) {
        throw new Error('Wait for the current composer operation to finish')
      }
      const textarea = textareaRef.current
      return {
        text: inputValueRef.current,
        attachments: latestDraft.current.textAttachments,
        pastePositions: [...pastePositions.current],
        selection: textarea ? [textarea.selectionStart, textarea.selectionEnd] : null,
        focused: textarea !== null && document.activeElement === textarea
      }
    })
  }, [isUpdatingSkills])

  const activateSkillFromInput = useCallback(async (name: string): Promise<boolean> => {
    if (skillInputBusyRef.current) return false
    if (editingQueue) {
      toast.info('Finish editing the queued message before activating a skill')
      return false
    }
    const submittedInput = inputValueRef.current
    skillInputBusyRef.current = true
    try {
      const activated = await activateSkill(name)
      if (!activated || inputValueRef.current !== submittedInput) {
        return false
      }
      setInputContent('')
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
        caretOverlayRef.current?.updateCaret()
      })
      return true
    } finally {
      skillInputBusyRef.current = false
    }
  }, [activateSkill, editingQueue, setInputContent])

  const deactivateSkillFromInput = useCallback(async (name: string): Promise<boolean> => {
    if (skillInputBusyRef.current) return false
    if (editingQueue) {
      toast.info('Finish editing the queued message before deactivating a skill')
      return false
    }
    const sourceQueueKey = activeQueueKeyRef.current
    skillInputBusyRef.current = true
    try {
      const deactivated = await deactivateSkill(name)
      if (deactivated) {
        requestAnimationFrame(() => {
          if (activeQueueKeyRef.current !== sourceQueueKey) return
          textareaRef.current?.focus()
          caretOverlayRef.current?.updateCaret()
        })
      }
      return deactivated
    } finally {
      skillInputBusyRef.current = false
    }
  }, [deactivateSkill, editingQueue])

  const submitSkillCommand = useCallback(async (input: string): Promise<boolean> => {
    const name = parseStandaloneSkillCommand(input)
    if (name === null) return false
    if (!name) {
      toast.info('Choose a skill to activate')
      return false
    }
    return await activateSkillFromInput(name)
  }, [activateSkillFromInput])

  const skillCommands = useMemo<SlashCommand[]>(() => skills.map(skill => ({
    cmd: `/sk:${skill.name}`,
    label: skill.name,
    description: skill.description,
    active: activeSkills.includes(skill.name),
    action: (): Promise<boolean> => activateSkillFromInput(skill.name)
  })), [skills, activeSkills, activateSkillFromInput])

  // Callback to handle command execution with textarea cleanup
  const handleCommandExecute = useCallback((command: SlashCommand): void => {
    if (command.cmd.startsWith('/sk:')) return
    const textarea = textareaRef.current
    if (textarea) {
      const cursorPos = textarea.selectionStart
      const beforeCursor = inputContent.slice(0, cursorPos)
      const afterCursor = inputContent.slice(cursorPos)
      const lastSlashIndex = beforeCursor.lastIndexOf('/')

      if (lastSlashIndex > -1) {
        const newContent = beforeCursor.slice(0, lastSlashIndex) + afterCursor
        setInputContent(newContent)

        requestAnimationFrame(() => {
          textarea.focus()
          textarea.setSelectionRange(lastSlashIndex, lastSlashIndex)
          caretOverlayRef.current?.updateCaret()
        })
      }
    }
  }, [inputContent])

  // Use enhanced slash commands hook
  const {
    startNewChat: startNewChatBase,
    isOpen: commandPanelOpen,
    selectedIndex: selectedCommandIndex,
    filteredCommands,
    executeCommand,
    handleKeyDown: handleCommandKeyDown,
    handleInputChange: handleCommandInputChange,
    handleBlur: handleCommandBlur,
    setIsOpen: setCommandPanelOpen
  } = useSlashCommands({
    textareaRef,
    onCommandExecute: handleCommandExecute,
    skillCommands,
    onSkillCommandSubmit: submitSkillCommand
  })

  const isSkillCommand = parseStandaloneSkillCommand(inputContent) !== null
  useEffect(() => {
    if (commandPanelOpen && isSkillCommand) refreshSkills()
  }, [commandPanelOpen, isSkillCommand, refreshSkills])
  const skillEmptyMessage = isSkillCommand
    ? skillsLoading
      ? 'Loading skills…'
      : skillsLoadError ?? 'No matching skills'
    : undefined

  const fillInput = useCallback((text: string) => {
    setInputContent(text)
    handleCommandInputChange(text)

    requestAnimationFrame(() => {
      const textarea = textareaRef.current
      if (!textarea) return

      textarea.focus()
      textarea.value = text
      textarea.setSelectionRange(text.length, text.length)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      caretOverlayRef.current?.updateCaret(true)
    })
  }, [handleCommandInputChange])

  useImperativeHandle(ref, () => ({
    fillInput
  }), [fillInput])

  const setInputAreaContentRef = useCallback((node: HTMLDivElement | null) => {
    setModelMenuCollisionBoundary(node)
  }, [])

  const updateWelcomeFocus = useCallback((focused: boolean) => {
    setIsWelcomeFocused(current => current === focused ? current : focused)
    onWelcomeFocusStateChange?.(focused)
  }, [onWelcomeFocusStateChange])

  const holdWelcomeInteraction = useCallback(() => {
    if (!welcomeVisualMode) {
      return
    }

    if (welcomeInteractionReleaseFrameRef.current) {
      window.cancelAnimationFrame(welcomeInteractionReleaseFrameRef.current)
      welcomeInteractionReleaseFrameRef.current = null
    }

    setIsWelcomeInteractionHeld(true)
  }, [welcomeVisualMode])

  const releaseWelcomeInteraction = useCallback(() => {
    if (!welcomeVisualMode) {
      return
    }

    if (welcomeInteractionReleaseFrameRef.current) {
      window.cancelAnimationFrame(welcomeInteractionReleaseFrameRef.current)
    }

    // Radix restores trigger focus after onCloseAutoFocus returns.
    welcomeInteractionReleaseFrameRef.current = window.requestAnimationFrame(() => {
      setIsWelcomeFocused(Boolean(rootRef.current?.contains(document.activeElement)))
      setIsWelcomeInteractionHeld(false)
      welcomeInteractionReleaseFrameRef.current = null
    })
  }, [welcomeVisualMode])

  useEffect(() => {
    if (welcomeVisualMode) {
      return
    }

    updateWelcomeFocus(false)
    setIsWelcomePopoverOpen(false)
    setIsWelcomeInteractionHeld(false)
  }, [updateWelcomeFocus, welcomeVisualMode])

  useEffect(() => {
    return () => {
      if (welcomeInteractionReleaseFrameRef.current) {
        window.cancelAnimationFrame(welcomeInteractionReleaseFrameRef.current)
        welcomeInteractionReleaseFrameRef.current = null
      }
    }
  }, [])

  // Extend startNewChat to include local state reset
  const startNewChat = useCallback(() => {
    if (!currentChatUuid) {
      useChatInputQueueStore.getState().clear(queueScope)
    }
    setInputContent('')
    setTextAttachments([])
    pastePositions.current.clear()
    startNewChatBase()
    editUserInstructionDraft('')
  }, [currentChatUuid, editUserInstructionDraft, queueScope, startNewChatBase])

  const {
    onSubmit: handleChatSubmit,
    cancel: cancelChatSubmit,
    steer: steerChatRun
  } = useChatRun()
  const handleChatSubmitCallback = useCallback((text, img, options) => handleChatSubmit(text, img, options), [handleChatSubmit])
  const submitMessage = useCallback((payload: QueuedChatMessagePayload) => {
    onMessagesUpdate?.()
    const thinking = toUnifiedRequestThinkingOption(effectiveThinkingLevel)
    const promise = handleChatSubmitCallback(payload.text, payload.images, {
      ...(payload.textAttachments?.length ? { textAttachments: payload.textAttachments } : {}),
      options: thinking ? { thinking } : undefined
    })
    const identity = getActiveChatRunIdentity(currentChatUuid)
    const scope = { chatUuid: identity?.chatUuid ?? currentChatUuid, submissionId: identity?.submissionId ?? null }
    useChatInputQueueStore.getState().setSubmittedDraft(scope, payload)
    return Promise.resolve(promise).catch(() => {
      useChatInputQueueStore.getState().failSubmittedDraft(scope)
      toast.error('Failed to send message. Your content has been preserved')
    })
  }, [effectiveThinkingLevel, handleChatSubmitCallback, onMessagesUpdate, currentChatUuid])

  const enqueueMessage = useCallback((payload: QueuedChatMessagePayload) => {
    if (queuedMessages.length >= RUN_STEERING_LIMITS.maxPendingItems) {
      toast.warning(`Queue is full (max ${RUN_STEERING_LIMITS.maxPendingItems})`)
      return
    }
    setQueuedMessages(prev => [...prev, {
      ...payload,
      id: uuidv4(),
      status: 'queued'
    }])
    setInputContent('')
    setTextAttachments([])
    pastePositions.current.clear()
    setImageSrcBase64List([])

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.value = ''
        textareaRef.current.dispatchEvent(new Event('input', { bubbles: true }))
        caretOverlayRef.current?.updateCaret()
      }
    })
  }, [queuedMessages.length, setImageSrcBase64List, setQueuedMessages])

  const isSubmitBlocked = isSubmissionBlocked(runPhase, postRunJobs)
  const shouldQueueSubmission = getShouldQueueSubmission({
    runPhase,
    postRunJobs,
    queuePaused,
    queuedMessageCount: queuedMessages.length
  })
  const isWelcomeExpanded = welcomeVisualMode && (
    isWelcomeFocused ||
    isWelcomePopoverOpen ||
    isWelcomeInteractionHeld ||
    activeSkills.length > 0 ||
    inputContent.trim().length > 0 ||
    imageSrcBase64List.length > 0 || textAttachments.length > 0
  )

  const onSubmitClick = useCallback((_event?: React.MouseEvent | React.KeyboardEvent, overrideText?: string) => {
    const rawInput = overrideText ?? inputContent
    const trimmedInput = rawInput.trim()
    if (isUpdatingSkills || skillInputBusyRef.current) return
    if (parseStandaloneSkillCommand(rawInput) !== null) {
      void submitSkillCommand(rawInput).then(activated => {
        if (activated) setCommandPanelOpen(false)
      })
      return
    }
    if (!trimmedInput && !textAttachments.length && !imageSrcBase64List.length) {
      return
    }
    if (hasPendingUserQuestion) {
      toast.info('Answer the pending question to continue')
      return
    }
    const activeModelRef = ensureSelectedModelRef()
    if (!activeModelRef) {
      toast.warning('Please select a model')
      return
    }

    setQueuePaused(false)

    const payload = {
      text: trimmedInput,
      images: imageSrcBase64List,
      ...(textAttachments.length ? { textAttachments } : {})
    }

    if (editingQueue) {
      const editingItem = queueOwner.editingMessage
      const editedPayload = {
        text: trimmedInput,
        images: imageSrcBase64List,
        ...(textAttachments.length ? { textAttachments } : {})
      }

      setInputContent('')
      setTextAttachments([])
      pastePositions.current.clear()
      setImageSrcBase64List([])

      if (shouldQueueSubmission) {
        useChatInputQueueStore.getState().finishEditing(queueScope, {
          ...editedPayload,
          id: editingItem?.id ?? uuidv4(),
          status: 'queued'
        })
        return
      }

      useChatInputQueueStore.getState().finishEditing(queueScope)
      useChatStore.getState().forceCompleteTypewriter?.()
      submitMessage(editedPayload)
      return
    }

    if (shouldQueueSubmission) {
      enqueueMessage(payload)
      return
    }

    useChatStore.getState().forceCompleteTypewriter?.()
    submitMessage(payload)
    setInputContent('')
    setTextAttachments([])
    pastePositions.current.clear()
    setImageSrcBase64List([])

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.value = ''
        textareaRef.current.dispatchEvent(new Event('input', { bubbles: true }))
        caretOverlayRef.current?.updateCaret()
      }
    })
  }, [
    inputContent,
    textAttachments,
    imageSrcBase64List,
    selectedModelRef,
    ensureSelectedModelRef,
    queuePaused,
    editingQueue,
    queueOwner.editingMessage,
    queueScope,
    queuedMessages.length,
    shouldQueueSubmission,
    enqueueMessage,
    submitMessage,
    setImageSrcBase64List,
    setQueuePaused,
    hasPendingUserQuestion,
    isUpdatingSkills,
    submitSkillCommand,
    setCommandPanelOpen
  ])

  const insertQueuedMessage = useCallback(async () => {
    const first = queuedMessages[0]
    const canSteerCurrentRun = runPhase === 'submitting' || runPhase === 'streaming'
    if (
      !first
      || first.status !== 'queued'
      || queuePaused
      || !canSteerCurrentRun
      || hasPendingUserQuestion
    ) {
      return
    }

    setQueuedMessages(prev => prev.map((item, index) => (
      index === 0 && item.id === first.id
        ? { ...item, status: 'inserting' }
        : item
    )))

    try {
      const result = await steerChatRun({
        queueItemId: first.id,
        text: first.text,
        images: first.images,
        ...(first.textAttachments?.length ? { textAttachments: first.textAttachments } : {})
      })
      if (result.accepted) {
        return
      }

      setQueuedMessages(prev => prev.map(item => (
        item.id === first.id ? { ...item, status: 'queued' } : item
      )))
      toast.warning(getSteerRejectionMessage(result.reason))
    } catch {
      setQueuedMessages(prev => prev.map(item => (
        item.id === first.id ? { ...item, status: 'queued' } : item
      )))
      toast.error('Failed to insert queued message')
    }
  }, [hasPendingUserQuestion, queuePaused, queuedMessages, runPhase, setQueuedMessages, steerChatRun])

  useEffect(() => {
    if (
      isSubmitBlocked
      || isUpdatingSkills
      || queuePaused
      || editingQueue
      || queuedMessages.length === 0
      || queuedMessages[0].status === 'inserting'
    ) {
      return
    }
    const queueScopeChanged = previousQueueKeyRef.current !== queueKey
    if (queueScopeChanged) {
      queueFlushingRef.current = false
    } else if (queueFlushingRef.current) {
      return
    }
    if (queueTimerRef.current) {
      window.clearTimeout(queueTimerRef.current)
    }
    const scheduledQueueKey = queueKey
    queueTimerRef.current = window.setTimeout(() => {
      const latestState = useChatStore.getState()
      if (skillInputBusyRef.current || isSubmissionBlocked(latestState.runPhase, latestState.postRunJobs)) {
        return
      }
      const nextItem = selectQueuedPayloadForFlush({
        owners: useChatInputQueueStore.getState().owners,
        scheduledQueueKey,
        activeQueueKey: activeQueueKeyRef.current
      })
      if (!nextItem) {
        return
      }
      queueFlushingRef.current = true
      useChatInputQueueStore.getState().setMessages(queueScope, [])
      submitMessage(nextItem)
    }, 200)
    return () => {
      if (queueTimerRef.current) {
        window.clearTimeout(queueTimerRef.current)
        queueTimerRef.current = null
      }
    }
  }, [
    isSubmitBlocked,
    isUpdatingSkills,
    queuePaused,
    editingQueue,
    queueKey,
    queueScope,
    queuedMessages.length,
    queuedMessages[0]?.status,
    submitMessage
  ])

  useEffect(() => {
    if (!isSubmitBlocked) {
      queueFlushingRef.current = false
    }
  }, [isSubmitBlocked])

  useEffect(() => {
    if (isSubmitBlocked) {
      return
    }
    const lastAssistant = [...messages].reverse().find(msg => msg.body.role === 'assistant')
    const hasError = (lastAssistant?.body?.segments || []).some(segment => (segment as any).type === 'error')
    if (hasError) {
      setQueuePaused(true)
    }
  }, [isSubmitBlocked, messages, setQueuePaused])

  useEffect(() => {
    if (previousQueueKeyRef.current === queueKey) {
      return
    }

    previousQueueKeyRef.current = queueKey
    queueFlushingRef.current = false
    if (skillCreatedChatUuidRef.current === currentChatUuid && currentChatUuid) {
      skillCreatedChatUuidRef.current = null
      return
    }
    skillCreatedChatUuidRef.current = null
    // First-submission recovery keeps any draft entered while the IPC request was pending.
    if (queueOwner.failedDraft) return
    setInputContent('')
    setTextAttachments([])
    pastePositions.current.clear()
    setImageSrcBase64List([])
  }, [queueKey, currentChatUuid, setImageSrcBase64List])

  useEffect(() => {
    if (!queueOwner.failedDraft) return
    const payload = useChatInputQueueStore.getState().takeFailedDraft(queueScope)
    if (!payload) return
    const draft = latestDraft.current
    const isSubmittedDraft = draft.inputContent.trim() === payload.text
      && draft.textAttachments === payload.textAttachments
      && draft.imageSrcBase64List === payload.images
    if (isSubmittedDraft || (!draft.inputContent && !draft.textAttachments.length && !draft.imageSrcBase64List.length)) {
      setInputContent(payload.text)
      setTextAttachments(payload.textAttachments ?? [])
      setImageSrcBase64List(payload.images)
    } else {
      setQueuedMessages(items => [{ ...payload, id: uuidv4(), status: 'queued' }, ...items])
    }
  }, [queueOwner.failedDraft, queueScope, setImageSrcBase64List, setQueuedMessages])
  useEffect(() => {
    const editingMessage = queueOwner.editingMessage
    if (!editingMessage || queueOwner.failedDraft) {
      return
    }

    setInputContent(editingMessage.text)
    setTextAttachments(editingMessage.textAttachments ?? [])
    setImageSrcBase64List(editingMessage.images)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      caretOverlayRef.current?.updateCaret()
    })
  }, [queueKey, queueOwner.editingMessage, setImageSrcBase64List])

  const startEditQueuedMessage = useCallback(() => {
    if (
      editingQueue
      || queuedMessages.length === 0
      || queuedMessages[0].status === 'inserting'
    ) {
      return
    }
    if (inputContent.trim() || textAttachments.length || imageSrcBase64List.length) {
      if (queuedMessages.length >= RUN_STEERING_LIMITS.maxPendingItems) {
        toast.warning('Queue is full. Send or clear your draft before editing')
        return
      }
      setQueuedMessages(items => [...items, {
        id: uuidv4(), status: 'queued', text: inputContent,
        images: imageSrcBase64List,
        ...(textAttachments.length ? { textAttachments } : {})
      }])
    }
    const first = useChatInputQueueStore.getState().beginEditing(queueScope)
    if (!first) {
      return
    }
    setInputContent(first.text || '')
    setTextAttachments(first.textAttachments ?? [])
    setImageSrcBase64List(first.images || [])
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      caretOverlayRef.current?.updateCaret()
    })
  }, [editingQueue, queueScope, queuedMessages, setImageSrcBase64List, inputContent, textAttachments, imageSrcBase64List, setQueuedMessages])

  const removeFirstQueuedMessage = useCallback(() => {
    setQueuedMessages(prev => {
      const first = prev[0]
      if (!first || first.status === 'inserting') {
        return prev
      }
      return prev.slice(1)
    })
  }, [setQueuedMessages])

  const onTextAreaChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value
    setInputContent(value)

    // Delegate command detection to the hook
    handleCommandInputChange(value)
  }, [handleCommandInputChange, setInputContent])

  const onTextAreaKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || isComposingRef.current)) {
      return
    }
    if (e.shiftKey && e.key === 'ArrowUp') {
      if (
        queuedMessages.length > 0
        && queuedMessages[0].status === 'queued'
        && !editingQueue
      ) {
        e.preventDefault()
        startEditQueuedMessage()
        return
      }
    }

    // Delegate command palette navigation to the hook
    const handled = handleCommandKeyDown(e)
    if (handled) return

    // Handle Enter for submit, Shift+Enter for newline
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (parseStandaloneSkillCommand(inputContent) !== null) {
        onSubmitClick(e)
        return
      }
      if (hasPendingUserQuestion) {
        toast.info('Answer the pending question to continue')
        return
      }
      if (!inputContent.trim() && !textAttachments.length && !imageSrcBase64List.length) {
        toast.error('Input text content is required')
        return
      }
      if (!ensureSelectedModelRef()) {
        toast.error('Please select a model')
        return
      }
      onSubmitClick(e)
      return
    }
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault()
      const target = e.currentTarget
      const currentValue = target.value
      const start = target.selectionStart ?? currentValue.length
      const end = target.selectionEnd ?? currentValue.length
      const nextValue = `${currentValue.slice(0, start)}\n${currentValue.slice(end)}`
      setInputContent(nextValue)
      handleCommandInputChange(nextValue)
      requestAnimationFrame(() => {
        const nextPos = start + 1
        target.selectionStart = nextPos
        target.selectionEnd = nextPos
        target.scrollTop = target.scrollHeight
        caretOverlayRef.current?.updateCaret(true)
      })
    }
  }, [
    handleCommandKeyDown,
    onSubmitClick,
    inputContent,
    textAttachments,
    imageSrcBase64List,
    selectedModelRef,
    ensureSelectedModelRef,
    queuedMessages.length,
    editingQueue,
    startEditQueuedMessage,
    hasPendingUserQuestion
  ])

  const onTextAreaCompositionStart = useCallback(() => {
    isComposingRef.current = true
  }, [])

  const onTextAreaCompositionEnd = useCallback(() => {
    isComposingRef.current = false
  }, [])

  const removeTextAttachment = useCallback((id: string) => {
    setTextAttachments(items => items.filter(item => item.id !== id))
    pastePositions.current.delete(id)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  const restoreTextAttachment = useCallback((attachment: TextAttachment) => {
    const position = Math.min(pastePositions.current.get(attachment.id) ?? textareaRef.current?.selectionStart ?? inputContent.length, inputContent.length)
    const text = inputContent.slice(0, position) + attachment.text + inputContent.slice(position)
    setInputContent(text)
    handleCommandInputChange(text)
    removeTextAttachment(attachment.id)
    requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(position + attachment.text.length, position + attachment.text.length)
      caretOverlayRef.current?.updateCaret()
    })
  }, [inputContent, handleCommandInputChange, removeTextAttachment])

  const onTextAreaPaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedText = event.clipboardData.getData('text/plain')
    if (shouldAttachPastedText(pastedText)) {
      event.preventDefault()
      const textarea = event.currentTarget
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const id = uuidv4()
      const text = inputContent.slice(0, start) + inputContent.slice(end)
      pasteNumber.current = Math.max(pasteNumber.current, ...textAttachments.map(item => Number(item.filename.match(/\d+/)?.[0] ?? 0))) + 1
      const filename = `pasted-text-${pasteNumber.current}.txt`
      setTextAttachments(items => [...items, { id, filename, text: pastedText }])
      setInputContent(text)
      pastePositions.current.set(id, start)
      handleCommandInputChange(text)
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
        textareaRef.current?.setSelectionRange(start, start)
        caretOverlayRef.current?.updateCaret()
      })
    }
    const items = (event.clipboardData || (event as any).originalEvent.clipboardData).items
    let blob: File | null = null

    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) {
        // found image from clipboard
        blob = items[i].getAsFile()
        break
      }
    }
    if (blob) {
      const reader = new FileReader()
      pendingImageReads.current += 1
      reader.onloadend = (): void => {
        pendingImageReads.current -= 1
        setImageSrcBase64List([...imageSrcBase64List, reader.result as string])
      }
      reader.readAsDataURL(blob)
    }
  }, [imageSrcBase64List, setImageSrcBase64List, inputContent, textAttachments, handleCommandInputChange, setInputContent])

  const onTextAreaBlur = useCallback(() => {
    // Delegate blur handling to the hook
    handleCommandBlur()
  }, [handleCommandBlur])

  // Handle drag and drop events
  const onDragEnter = useCallback((e: React.DragEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(true)
  }, [])

  const onDragLeave = useCallback((e: React.DragEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
  }, [])

  const onDragOver = useCallback((e: React.DragEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const onDrop = useCallback(async (e: React.DragEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)

    const files = Array.from(e.dataTransfer.files)

    // Get the first file/folder path and set as workspace
    if (files.length > 0) {
      try {
        const fullPath = window.electron.webUtils.getPathForFile(files[0])
        // console.log('[ChatInputArea] Dropped file/folder full path:', fullPath)

        // Check if the path is a directory
        const checkResult = await invokeCheckIsDirectory(fullPath)
        if (!checkResult.success || !checkResult.isDirectory) {
          toast.warning('Please drop a folder, not a file')
          return
        }

        // Set workspace path to trigger ChatInputActions
        setWorkspacePathToSelect(fullPath)

        // Reset after a short delay to allow re-triggering
        setTimeout(() => setWorkspacePathToSelect(null), 100)
      } catch (error) {
        // console.error('[ChatInputArea] Failed to get file path:', error)
        toast.error('Failed to process dropped item')
      }
    }
  }, [])

  const firstQueuedMessage = queuedMessages[0]
  const queuedMessageRail = firstQueuedMessage ? (
    <QueuedMessageRail
      message={firstQueuedMessage}
      remainingCount={Math.max(0, queuedMessages.length - 1)}
      paused={queuePaused}
      compacting={postRunJobs.compression === 'pending'}
      canInsert={
        !editingQueue
        && !hasPendingUserQuestion
        && (runPhase === 'submitting' || runPhase === 'streaming')
      }
      onInsert={() => {
        void insertQueuedMessage()
      }}
      onEdit={startEditQueuedMessage}
      onRemove={removeFirstQueuedMessage}
    />
  ) : null

  const activeSkillsSlot = activeSkills.length ? (
    <ActiveSkillsSlot
      key={currentChatUuid}
      names={activeSkills}
      onDeactivate={deactivateSkillFromInput}
      disabled={isUpdatingSkills || runPhase !== 'idle' || postRunJobs.title === 'pending' || postRunJobs.compression === 'pending' || hasPendingUserQuestion || editingQueue}
    />
  ) : null

  if (welcomeVisualMode) {
    return (
      <div
        ref={rootRef}
        id='inputArea'
        data-expanded={isWelcomeExpanded ? 'true' : 'false'}
        className="shared-prompt-welcome-frame rounded-md bg-transparent"
        onFocusCapture={event => {
          if (event.currentTarget.contains(event.target)) {
            setIsWelcomeFocused(true)
          }
          onWelcomeFocusStateChange?.((event.target as EventTarget) === textareaRef.current)
        }}
        onBlurCapture={event => {
          const nextFocusTarget = event.relatedTarget
          setIsWelcomeFocused(nextFocusTarget instanceof Node && event.currentTarget.contains(nextFocusTarget))
          onWelcomeFocusStateChange?.(nextFocusTarget === textareaRef.current)
        }}
      >
        <SharedPromptSurface
          ref={textareaRef}
          surfaceRef={setInputAreaContentRef}
          expanded={isWelcomeExpanded}
          textareaClassName="caret-transparent"
          isDragging={isDragging}
          value={inputContent}
          placeholder={hasPendingUserQuestion ? 'Answer the question above to continue' : 'Ask @i what to work on...'}
          onChange={onTextAreaChange}
          onKeyDown={onTextAreaKeyDown}
          onCompositionStart={onTextAreaCompositionStart}
          onCompositionEnd={onTextAreaCompositionEnd}
          onPaste={onTextAreaPaste}
          onBlur={onTextAreaBlur}
          onDragEnter={onDragEnter}
          onDragLeave={onDragLeave}
          onDragOver={onDragOver}
          onDrop={onDrop}
          topAccessory={queuedMessageRail}
          skillSlot={activeSkillsSlot}
          mediaGallery={imageSrcBase64List.length !== 0 ? <ChatImageGallery /> : null}
          textAttachmentGallery={textAttachments.length ? <TextAttachmentList attachments={textAttachments} onRemove={removeTextAttachment} onRestore={restoreTextAttachment} /> : null}
          bodyOverlay={(
            <CustomCaretOverlay
              ref={caretOverlayRef}
              textareaRef={textareaRef}
            />
          )}
          dropIndicator={isDragging ? (
            <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-background/15 backdrop-blur-[1px]">
              <span className="rounded-full bg-background/82 px-3 py-1.5 text-xs font-medium text-muted-foreground shadow-xs backdrop-blur-md">
                Drop a folder to set workspace
              </span>
            </div>
          ) : null}
          leftActions={(
            <ChatInputToolbar
              variant="baseline"
              selectedModel={selectedModel}
              modelOptions={modelOptions}
              plugins={plugins}
              selectedThinkingLevel={selectedThinkingLevel}
              permissionApprovalMode={permissionApprovalMode}
              modelMenuCollisionBoundary={modelMenuCollisionBoundary}
              setSelectedModelRef={setSelectedModelRef}
              setSelectedThinkingLevel={setSelectedThinkingLevel}
              setPermissionApprovalMode={setPermissionApprovalMode}
              onNewChat={startNewChat}
              onBaselineInteractionStart={holdWelcomeInteraction}
              onBaselinePopoverOpenChange={open => {
                setIsWelcomePopoverOpen(open)
                if (open) {
                  holdWelcomeInteraction()
                }
              }}
              onBaselinePopoverCloseAutoFocus={releaseWelcomeInteraction}
            />
          )}
          rightActions={(
            <ChatInputActions
              variant="baseline"
              runPhase={runPhase}
              onNewChat={startNewChat}
              onSubmit={onSubmitClick}
              onCancel={cancelChatSubmit}
              workspacePathToSelect={workspacePathToSelect}
              submitDisabled={(!inputContent.trim() && !textAttachments.length && !imageSrcBase64List.length) || hasPendingUserQuestion || isUpdatingSkills}
            />
          )}
        />

        <CommandPalette
          isOpen={commandPanelOpen}
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          textareaRef={textareaRef}
          onCommandClick={executeCommand}
          emptyMessage={skillEmptyMessage}
        />
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      id='inputArea'
      className="relative w-full rounded-md bg-transparent"
      style={{ '--chat-input-height': manualInputHeight === null ? undefined : `${manualInputHeight}px` } as React.CSSProperties}
    >
      <div
        role="separator"
        aria-label="Resize input area"
        aria-orientation="horizontal"
        aria-valuemin={96}
        aria-valuemax={Math.max(96, Math.round(window.innerHeight * 0.6))}
        aria-valuenow={manualInputHeight ?? 96}
        tabIndex={0}
        title="Drag to resize. Double-click or press Enter to restore automatic height."
        className="group absolute inset-x-2 -top-1 z-20 flex h-3 cursor-row-resize touch-none items-center justify-center rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        onPointerDown={event => {
          if (event.button !== 0 || inputResizeDrag.current) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          inputResizeDrag.current = {
            pointerId: event.pointerId,
            y: event.clientY,
            height: textareaRef.current?.getBoundingClientRect().height ?? 96
          }
        }}
        onPointerMove={event => {
          const drag = inputResizeDrag.current
          if (drag?.pointerId === event.pointerId) resizeInput(drag.height + drag.y - event.clientY)
        }}
        onPointerUp={event => {
          if (inputResizeDrag.current?.pointerId !== event.pointerId) return
          inputResizeDrag.current = null
          event.currentTarget.releasePointerCapture(event.pointerId)
        }}
        onPointerCancel={() => { inputResizeDrag.current = null }}
        onLostPointerCapture={() => { inputResizeDrag.current = null }}
        onDoubleClick={() => setManualInputHeight(null)}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === 'Home') {
            event.preventDefault()
            setManualInputHeight(null)
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            resizeInput((textareaRef.current?.getBoundingClientRect().height ?? 96) + (event.key === 'ArrowUp' ? 24 : -24))
          }
        }}
      >
        <span className="h-0.5 w-10 rounded-full bg-border opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
      </div>
      <div
        id="inputAreaContent"
        className="relative flex flex-col overflow-hidden bg-transparent px-2 py-1"
      >
        <div
          className="chat-input-card relative flex min-h-0 flex-col gap-2 overflow-hidden rounded-3xl"
        >
          <div className="min-w-0 overflow-hidden">
            <SharedPromptSurface
              ref={textareaRef}
              surfaceRef={setInputAreaContentRef}
              variant="chat"
              expanded
              bodyClassName="min-h-0"
              textareaClassName={cn(
                'caret-transparent overflow-y-auto text-sm font-medium leading-6',
                'px-4 pb-3 pt-3 text-gray-700 dark:text-gray-300',
                'placeholder:text-gray-400/80 dark:placeholder:text-gray-500/80',
                isDragging && 'bg-gray-100/40 dark:bg-gray-700/25'
              )}
              isDragging={isDragging}
              value={inputContent}
              placeholder={hasPendingUserQuestion ? 'Draft stays here while the question is pending' : 'Type anything to chat'}
              onChange={onTextAreaChange}
              onKeyDown={onTextAreaKeyDown}
              onCompositionStart={onTextAreaCompositionStart}
              onCompositionEnd={onTextAreaCompositionEnd}
              onPaste={onTextAreaPaste}
              onBlur={onTextAreaBlur}
              onDragEnter={onDragEnter}
              onDragLeave={onDragLeave}
              onDragOver={onDragOver}
              onDrop={onDrop}
              topAccessory={queuedMessageRail}
              skillSlot={activeSkillsSlot}
              mediaGallery={imageSrcBase64List.length !== 0 ? <ChatImageGallery /> : null}
          textAttachmentGallery={textAttachments.length ? <TextAttachmentList attachments={textAttachments} onRemove={removeTextAttachment} onRestore={restoreTextAttachment} /> : null}
              dropIndicator={isDragging ? (
                <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-background/18 backdrop-blur-[2px]">
                  <div className="rounded-2xl border border-border/60 bg-background/90 px-5 py-3 text-sm font-medium text-muted-foreground shadow-lg backdrop-blur-xl animate-in fade-in zoom-in-95 duration-200">
                    Drop folder to set workspace
                  </div>
                </div>
              ) : null}
              bodyOverlay={(
                <CustomCaretOverlay
                  ref={caretOverlayRef}
                  textareaRef={textareaRef}
                />
              )}
              leftActions={(
                <ChatInputToolbar
                  variant="surface"
                  selectedModel={selectedModel}
                  modelOptions={modelOptions}
                  plugins={plugins}
                  selectedThinkingLevel={selectedThinkingLevel}
                  permissionApprovalMode={permissionApprovalMode}
                  modelMenuCollisionBoundary={modelMenuCollisionBoundary}
                  setSelectedModelRef={setSelectedModelRef}
                  setSelectedThinkingLevel={setSelectedThinkingLevel}
                  setPermissionApprovalMode={setPermissionApprovalMode}
                  onNewChat={startNewChat}
                />
              )}
              rightActions={(
                <ChatInputActions
                  variant="surface"
                  runPhase={runPhase}
                  onNewChat={startNewChat}
                  onSubmit={onSubmitClick}
                  onCancel={cancelChatSubmit}
                  workspacePathToSelect={workspacePathToSelect}
                  submitDisabled={(!inputContent.trim() && !textAttachments.length && !imageSrcBase64List.length) || hasPendingUserQuestion || isUpdatingSkills}
                />
              )}
            />
          </div>
        </div>
      </div>

      {/* Command Palette */}
      <CommandPalette
        isOpen={commandPanelOpen}
        commands={filteredCommands}
        selectedIndex={selectedCommandIndex}
        textareaRef={textareaRef}
        onCommandClick={executeCommand}
        emptyMessage={skillEmptyMessage}
      />
    </div>
  )
})

export default memo(ChatInputArea)
