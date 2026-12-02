import type { ChatContextUsage, ChatContextUsageRequest } from '@shared/chat/contextUsage'
import { invokeChatContextUsageGet } from '@renderer/infrastructure/ipc'

/**
 * 获取聊天当前的上下文占用
 *
 * 主进程使用与自动压缩判定完全一致的口径（未压缩消息 + 活跃摘要），
 * 因此 UI 进度条与压缩触发不会漂移。
 */
const getChatContextUsage = async (
  request: ChatContextUsageRequest
): Promise<ChatContextUsage | null> => {
  return await invokeChatContextUsageGet(request)
}

export { getChatContextUsage }
