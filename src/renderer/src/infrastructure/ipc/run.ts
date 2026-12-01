import type { RunToolSelection } from '@shared/run/toolSelection'
import {
  RUN_CANCEL,
  RUN_PREVIEW_REPLAY,
  RUN_COMPRESSION_EXECUTE,
  RUN_PERMISSION_APPROVAL_MODE_UPDATE,
  RUN_START,
  RUN_STEER,
  RUN_TITLE_GENERATE,
  RUN_TOOL_CONFIRM,
  RUN_TOOL_CONFIRMATION_SNAPSHOT,
  RUN_TOOL_USER_QUESTION_LIST_PENDING,
  RUN_TOOL_USER_QUESTION_SUBMIT
} from '@shared/constants/index'
import type { RunSteerRequest, RunSteerResult } from '@shared/run/steering-events'
import type { RunCancelRequest, RunCancelResult } from '@shared/run/cancellation'
import type {
  PendingToolQuestion,
  ToolUserQuestionSubmitRequest,
  ToolUserQuestionSubmitResult
} from '@shared/tools/userQuestion'
import { invokeIpc } from './client'
import type {
  ToolConfirmationSnapshot,
  ToolConfirmationSubmitRequest,
  ToolConfirmationSubmitResult
} from '@shared/tools/confirmation'

export const invokeRunStart = (data: {
  submissionId: string
  input: {
    textCtx: string
    textAttachments?: TextAttachment[]
    mediaCtx: ClipbordImg[] | string[]
    toolSelection?: RunToolSelection
    options?: IUnifiedRequest['options']
    stream?: boolean
    chatUserInstruction?: string
    permissionApprovalMode?: PermissionApprovalMode
  }
  modelRef: ModelRef
  chatModelRef?: ModelRef
  chatId?: number
  chatUuid?: string
}): Promise<{ accepted: boolean; submissionId: string }> => invokeIpc(RUN_START, data)

export const invokeRunCancel = (data: RunCancelRequest): Promise<RunCancelResult> =>
  invokeIpc(RUN_CANCEL, data)
export const invokeRunPreviewReplay = (submissionId?: string): Promise<void> =>
  invokeIpc(RUN_PREVIEW_REPLAY, submissionId)
export const invokeRunSteer = (data: RunSteerRequest): Promise<RunSteerResult> =>
  invokeIpc(RUN_STEER, data)
export const invokeRunToolConfirm = (data: ToolConfirmationSubmitRequest): Promise<ToolConfirmationSubmitResult> =>
  invokeIpc(RUN_TOOL_CONFIRM, data)
export const invokeToolConfirmationSnapshot = (data: { chatUuid: string }): Promise<ToolConfirmationSnapshot> =>
  invokeIpc(RUN_TOOL_CONFIRMATION_SNAPSHOT, data)
export const invokeRunToolUserQuestionSubmit = (
  data: ToolUserQuestionSubmitRequest
): Promise<ToolUserQuestionSubmitResult> => invokeIpc(RUN_TOOL_USER_QUESTION_SUBMIT, data)
export const invokeRunToolUserQuestionListPending = (
  data: { chatUuid: string }
): Promise<{ questions: PendingToolQuestion[] }> => invokeIpc(RUN_TOOL_USER_QUESTION_LIST_PENDING, data)
export const invokeRunPermissionApprovalModeUpdate = (data: { chatUuid: string; permissionApprovalMode: PermissionApprovalMode }): Promise<{ updated: boolean }> =>
  invokeIpc(RUN_PERMISSION_APPROVAL_MODE_UPDATE, data)
export const invokeRunCompressionExecute = (data: {
  submissionId: string
  chatId: number
  chatUuid: string
  messages: MessageEntity[]
  model: AccountModel
  account: ProviderAccount
  providerDefinition: ProviderDefinition
  config?: CompressionConfig
}): Promise<CompressionResult> => invokeIpc(RUN_COMPRESSION_EXECUTE, data)
export const invokeRunTitleGenerate = (data: {
  submissionId: string
  chatId?: number
  chatUuid?: string
  content: string
  model: AccountModel
  account: ProviderAccount
  providerDefinition: ProviderDefinition
}): Promise<{ title: string }> => invokeIpc(RUN_TITLE_GENERATE, data)

export const invokeSubagentSnapshot = (chatUuid: string): Promise<import('@tools/subagent/index.d').SubagentRecord[]> =>
  invokeIpc('subagent:snapshot', { chatUuid })
