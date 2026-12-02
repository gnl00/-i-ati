/** Public renderer API for capabilities consumed outside the chat feature. */
export { useChatStore } from './state/chatStore'
export type {
  ChatStore,
  ChatState,
  ChatAction,
  RunPhase,
  PostRunJobsState,
  ArtifactsTab,
  ToolCallInspectorSelection
} from './state/chatStore'
export { getChatFromList, getChatWorkspacePath } from './chatWorkspace'
export { default as ChatStatsPanel } from './input/toolbar/ChatStatsPanel'
export { default as ChatWindow } from './shell/ChatWindow'
export { default as ChatSheet } from './shell/ChatSheet'
export { default as ChatSheetHover } from './shell/ChatSheetHover'
export { TaskPlanBar } from './task/TaskPlanBar'
export {
  ToolCallInspectorContent,
  findSelectedToolCall
} from './message/assistant-message/toolcall/ToolCallInspectorContent'
export { TasksPage } from './schedule/TasksPage'

export { retainChatRunIngress } from './runtime/chatRunEvent'
export { initializeSlotHandoff } from './state/slotHandoff'
