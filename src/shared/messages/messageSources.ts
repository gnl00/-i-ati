export const MESSAGE_SOURCE = {
  SCHEDULE: 'schedule',
  STREAM_PREVIEW: 'stream_preview',
  TELEGRAM: 'telegram',
  TELEGRAM_DELIVERY: 'telegram_delivery',
  TUI: 'tui',
  SYSTEM_PROMPT: 'system_prompt',
  SYSTEM_ENVIRONMENT_CONTEXT: 'system_environment_context',
  SKILLS_CONTEXT: 'skills_context',
  USER_INFO_CONTEXT: 'user_info_context',
  KNOWLEDGEBASE_CONTEXT: 'knowledgebase_context',
  EMOTION_CONTEXT: 'emotion_context',
  AWAKE_CONTEXT: 'awake_context',
  AVAILABLE_IMAGES_CONTEXT: 'available_images_context',
  COMPRESSION_SUMMARY: 'compression_summary',
  RUN_STOPPED: 'run_stopped',
  VISION_OBSERVATION: 'vision_observation',
  SUBAGENT_NOTIFICATION: 'subagent_notification',
  CONTEXT_WATERMARK: 'context_watermark'
} as const

export type MessageSource = typeof MESSAGE_SOURCE[keyof typeof MESSAGE_SOURCE]

export const HIDDEN_MESSAGE_SOURCES = new Set<string>([
  MESSAGE_SOURCE.SYSTEM_PROMPT,
  MESSAGE_SOURCE.SYSTEM_ENVIRONMENT_CONTEXT,
  MESSAGE_SOURCE.SKILLS_CONTEXT,
  MESSAGE_SOURCE.USER_INFO_CONTEXT,
  MESSAGE_SOURCE.KNOWLEDGEBASE_CONTEXT,
  MESSAGE_SOURCE.EMOTION_CONTEXT,
  MESSAGE_SOURCE.AWAKE_CONTEXT,
  MESSAGE_SOURCE.AVAILABLE_IMAGES_CONTEXT,
  MESSAGE_SOURCE.COMPRESSION_SUMMARY,
  MESSAGE_SOURCE.RUN_STOPPED,
  MESSAGE_SOURCE.VISION_OBSERVATION,
  MESSAGE_SOURCE.SUBAGENT_NOTIFICATION,
  MESSAGE_SOURCE.CONTEXT_WATERMARK
])

export function isInteractiveMessageSource(source?: string): boolean {
  return source === undefined || source === MESSAGE_SOURCE.TUI
}

// Delivery copies stay visible in the transcript but are not model conversation turns.
export function isTransportDeliveryMessage(message: ChatMessage): boolean {
  return message.source === MESSAGE_SOURCE.TELEGRAM_DELIVERY
    || (message.source === MESSAGE_SOURCE.TELEGRAM && message.role === 'assistant'
      && message.host?.direction === 'outbound' && !message.model && !message.modelRef
      && !message.toolCalls?.length)
}
