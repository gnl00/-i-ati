import { isTextAttachmentList } from '@shared/chat/textAttachments'
import { ipcMain } from 'electron'
import { chatDb } from '@main/db/chat'
import { createLogger } from '@main/logging/LogService'
import {
  RunService,
  type MainAgentRunInput
} from '@main/orchestration/chat/run'
import type {
  CompressionExecutionInput,
  TitleGenerationInput
} from '@main/orchestration/chat/maintenance'
import {
  DB_CHAT_SAVE,
  DB_CHAT_GET_ALL,
  DB_CHAT_GET_BY_ID,
  DB_CHAT_SEARCH,
  DB_CHAT_UPDATE,
  DB_CHAT_DELETE,
  CHAT_FORK,
  DB_CHAT_SKILL_ADD,
  DB_CHAT_SKILL_REMOVE,
  DB_CHAT_SKILLS_GET,
  RUN_START,
  RUN_CANCEL,
  RUN_PREVIEW_REPLAY,
  RUN_TOOL_CONFIRM,
  RUN_TOOL_CONFIRMATION_SNAPSHOT,
  RUN_TOOL_USER_QUESTION_SUBMIT,
  RUN_TOOL_USER_QUESTION_LIST_PENDING,
  RUN_STEER,
  RUN_PERMISSION_APPROVAL_MODE_UPDATE,
  RUN_COMPRESSION_EXECUTE,
  RUN_TITLE_GENERATE
} from '@shared/constants'
import { normalizePermissionApprovalMode, type PermissionApprovalMode } from '@tools/approval'
import { validateRunSteerRequest } from './runSteerValidation'
import type { ToolConfirmationSnapshot, ToolConfirmationSubmitResult } from '@shared/tools/confirmation'
import type { RunSteerResult } from '@shared/run/steering-events'
import type { PendingToolQuestion, ToolUserQuestionSubmitResult } from '@shared/tools/userQuestion'
import type { RunCancelRequest, RunCancelResult } from '@shared/run/cancellation'

const runService = new RunService()
const logger = createLogger('DatabaseIPC')

function toChatHostBindingSummary(binding: ChatHostBindingEntity): ChatHostBindingSummary {
  return {
    hostType: binding.hostType,
    hostChatId: binding.hostChatId,
    hostThreadId: binding.hostThreadId,
    status: binding.status,
    metadata: binding.metadata
  }
}

function attachHostBindingSummaries(chat: ChatEntity | undefined): ChatEntity | undefined {
  if (!chat?.uuid) {
    return chat
  }

  const hostBindings = chatDb.getChatHostBindingsByChatUuid(chat.uuid)
    .filter(binding => binding.status === 'active')
    .map(toChatHostBindingSummary)

  return {
    ...chat,
    hostBindings
  }
}

function attachSearchHostBindingSummaries(result: ChatSearchResult): ChatSearchResult {
  return {
    ...result,
    chat: attachHostBindingSummaries(result.chat) ?? result.chat
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validateRunStartRequest(data: unknown): data is MainAgentRunInput {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const request = data as Partial<MainAgentRunInput>
  const modelRef = request.modelRef as Partial<ModelRef> | undefined
  const input = request.input as Partial<MainAgentRunInput['input']> | undefined
  return isNonEmptyString(request.submissionId)
    && isNonEmptyString(modelRef?.accountId)
    && isNonEmptyString(modelRef?.modelId)
    && typeof input?.textCtx === 'string'
    && Array.isArray(input.mediaCtx)
    && isTextAttachmentList(input.textAttachments)
    && input.tools === undefined
    && (input.chatUserInstruction === undefined || typeof input.chatUserInstruction === 'string')
    && (input.toolSelection === undefined || (
      typeof input.toolSelection?.webSearchEnabled === 'boolean'
      && Array.isArray(input.toolSelection.toolNames)
      && input.toolSelection.toolNames.every(isNonEmptyString)
    ))
    && (request.chatId === undefined || Number.isSafeInteger(request.chatId))
    && (request.chatUuid === undefined || isNonEmptyString(request.chatUuid))
}

function validateRunCancelRequest(data: unknown): data is RunCancelRequest {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return false
  }

  const request = data as Partial<RunCancelRequest>
  const hasSubmissionId = request.submissionId !== undefined
  const hasChatUuid = request.chatUuid !== undefined
  const validSubmissionId = !hasSubmissionId || isNonEmptyString(request.submissionId)
  const validChatUuid = !hasChatUuid || isNonEmptyString(request.chatUuid)
  const validReason = request.reason === undefined || typeof request.reason === 'string'

  return validSubmissionId && validChatUuid && validReason && (hasSubmissionId || hasChatUuid)
}

export function registerChatHandlers(): void {
  const handleRunStart = async (
    _event: Electron.IpcMainInvokeEvent,
    data: unknown
  ): Promise<{ accepted: true; submissionId: string }> => {
    if (!validateRunStartRequest(data)) throw new Error('Invalid run submission')
    console.log(`[ChatSubmit IPC] Submit: ${data.submissionId}`)
    const handle = runService.submit(data)
    return { accepted: true as const, submissionId: handle.submissionId }
  }

  const handleRunCancel = async (
    _event: Electron.IpcMainInvokeEvent,
    data: unknown
  ): Promise<RunCancelResult> => {
    if (!validateRunCancelRequest(data)) {
      return { cancelled: false, reason: 'invalid_request' as const }
    }
    console.log(`[ChatSubmit IPC] Cancel: ${data.submissionId ?? data.chatUuid}`)
    return runService.cancel(data)
  }

  const handleRunToolConfirm = async (
    _event: Electron.IpcMainInvokeEvent,
    data: unknown
  ): Promise<ToolConfirmationSubmitResult> => runService.submitToolConfirmation(data, 'chat')

  const handleToolConfirmationSnapshot = async (
    _event: Electron.IpcMainInvokeEvent,
    data: { chatUuid?: unknown }
  ): Promise<ToolConfirmationSnapshot> => {
    if (!isNonEmptyString(data?.chatUuid)) return { version: 0, confirmations: [] }
    return runService.getToolConfirmationSnapshot(data.chatUuid)
  }

  const handleRunToolUserQuestionSubmit = async (
    _event: Electron.IpcMainInvokeEvent,
    data: unknown
  ): Promise<ToolUserQuestionSubmitResult> => runService.submitToolUserQuestion(data)

  const handleRunToolUserQuestionListPending = async (
    _event: Electron.IpcMainInvokeEvent,
    data: { chatUuid?: unknown }
  ): Promise<{ questions: PendingToolQuestion[] }> => {
    if (typeof data?.chatUuid !== 'string' || data.chatUuid.trim().length === 0) {
      return { questions: [] }
    }
    return { questions: runService.listPendingToolUserQuestions(data.chatUuid) }
  }

  const handleRunSteer = async (
    _event: Electron.IpcMainInvokeEvent,
    data: unknown
  ): Promise<RunSteerResult> => {
    const validated = validateRunSteerRequest(data)
    if (!validated.valid) {
      return { accepted: false, reason: validated.reason }
    }
    return runService.steer(validated.request)
  }

  const handleRunPermissionApprovalModeUpdate = async (
    _event: Electron.IpcMainInvokeEvent,
    data: { chatUuid: string; permissionApprovalMode: PermissionApprovalMode }
  ): Promise<{ updated: boolean }> => {
    const updated = runService.updatePermissionApprovalModeForChat(
      data.chatUuid,
      normalizePermissionApprovalMode(data.permissionApprovalMode)
    )
    return { updated }
  }

  ipcMain.handle(DB_CHAT_SAVE, async (_event, data) => {
    logger.info('chat.save')
    return chatDb.saveChat(data)
  })

  ipcMain.handle(DB_CHAT_GET_ALL, async () => {
    logger.info('chat.get_all')
    return chatDb.getAllChats().map(chat => attachHostBindingSummaries(chat) ?? chat)
  })

  ipcMain.handle(DB_CHAT_GET_BY_ID, async (_event, id) => {
    logger.info('chat.get_by_id', { id })
    return attachHostBindingSummaries(chatDb.getChatById(id))
  })

  ipcMain.handle(DB_CHAT_SEARCH, async (_event, args: ChatSearchRequest) => {
    logger.info('chat.search', {
      queryLength: args?.query?.trim().length ?? 0,
      limit: args?.limit
    })
    return chatDb.searchChats(args).map(attachSearchHostBindingSummaries)
  })

  ipcMain.handle(DB_CHAT_UPDATE, async (_event, data) => {
    logger.info('chat.update', { id: data.id })
    return chatDb.updateChat(data)
  })

  ipcMain.handle(DB_CHAT_DELETE, async (_event, id) => {
    logger.info('chat.delete', { id })
    return chatDb.deleteChat(id)
  })

  ipcMain.handle(CHAT_FORK, async (_event, request: ChatForkRequest) => {
    logger.info('chat.fork', {
      sourceChatId: request?.sourceChatId,
      forkedFromMessageId: request?.forkedFromMessageId
    })
    return chatDb.forkChat(request)
  })

  ipcMain.handle(DB_CHAT_SKILL_ADD, async (_event, { chatId, skillName }) => {
    logger.info('chat_skill.add', { chatId, skillName })
    return chatDb.addSkill(chatId, skillName)
  })

  ipcMain.handle(DB_CHAT_SKILL_REMOVE, async (_event, { chatId, skillName }) => {
    logger.info('chat_skill.remove', { chatId, skillName })
    return chatDb.removeSkill(chatId, skillName)
  })

  ipcMain.handle(DB_CHAT_SKILLS_GET, async (_event, chatId) => {
    logger.info('chat_skill.get', { chatId })
    return chatDb.getSkills(chatId)
  })

  ipcMain.handle(RUN_START, handleRunStart)

  ipcMain.handle(RUN_CANCEL, handleRunCancel)
  ipcMain.handle(RUN_PREVIEW_REPLAY, (_event, submissionId?: string) => {
    if (submissionId === undefined || isNonEmptyString(submissionId)) {
      runService.replayDesktopPreviews(submissionId)
    }
  })

  ipcMain.handle(RUN_TOOL_CONFIRM, handleRunToolConfirm)
  ipcMain.handle(RUN_TOOL_CONFIRMATION_SNAPSHOT, handleToolConfirmationSnapshot)
  ipcMain.handle(RUN_TOOL_USER_QUESTION_SUBMIT, handleRunToolUserQuestionSubmit)
  ipcMain.handle(RUN_TOOL_USER_QUESTION_LIST_PENDING, handleRunToolUserQuestionListPending)

  ipcMain.handle(RUN_STEER, handleRunSteer)

  ipcMain.handle(RUN_PERMISSION_APPROVAL_MODE_UPDATE, handleRunPermissionApprovalModeUpdate)

  ipcMain.handle(RUN_COMPRESSION_EXECUTE, async (_event, data: CompressionExecutionInput) => {
    console.log('[Compression IPC] Execute')
    return await runService.executeCompression(data)
  })

  ipcMain.handle(RUN_TITLE_GENERATE, async (_event, data: TitleGenerationInput) => {
    console.log('[Title IPC] Generate title')
    return await runService.generateTitle(data)
  })
}
