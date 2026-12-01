export type MessageSegmentPatch = {
  segment: MessageSegment
  replaceSegments?: MessageSegment[]
  content?: ChatMessage['content']
  toolCalls?: IToolCall[]
  typewriterCompleted?: boolean
}

/** UTF-16 offsets into the active preview segment and, for text, the message body. */
export type PreviewSegmentAppend = {
  segmentId: string
  segmentType: 'text' | 'reasoning'
  offset: number
  contentOffset?: number
  text: string
}

export const CHAT_RENDER_EVENTS = {
  MESSAGE_CREATED: 'message.created',
  MESSAGE_UPDATED: 'message.updated',
  MESSAGE_SEGMENT_UPDATED: 'message.segment.updated',
  PREVIEW_UPDATED: 'preview.updated',
  PREVIEW_SEGMENT_UPDATED: 'preview.segment.updated',
  PREVIEW_SEGMENT_APPENDED: 'preview.segment.appended',
  PREVIEW_CLEARED: 'preview.cleared',
  TOOL_RESULT_ATTACHED: 'tool.result.attached'
} as const

export type ChatRenderEventPayloads = {
  'message.created': { message: MessageEntity }
  'message.updated': { message: MessageEntity }
  'message.segment.updated': { messageId: number; revision: number; patch: MessageSegmentPatch }
  'preview.updated': { message: MessageEntity }
  'preview.segment.updated': {
    chatId?: number
    chatUuid?: string
    patch: MessageSegmentPatch
  }
  'preview.segment.appended': PreviewSegmentAppend
  'preview.cleared': Record<string, never>
  'tool.result.attached': { toolCallId: string; message: MessageEntity }
}
