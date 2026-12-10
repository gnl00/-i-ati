import { memo } from 'react'
import { ToolCallGroup } from '../toolcall/ToolCallGroup'
import { ErrorMessage } from '../../error-message'
import { ReasoningSegment } from '../segments/ReasoningSegment'
import type { SupportSegmentRenderItem } from '../model/assistantMessageMapper'

export interface AssistantSupportSegmentContentProps {
  item: SupportSegmentRenderItem
  fullWidth?: boolean
  nestedDisclosure?: boolean
  workDetails?: boolean
  onTypingChange?: () => void
}

export const AssistantSupportSegmentContent = memo(function AssistantSupportSegmentContent({
  item,
  fullWidth = false,
  nestedDisclosure = false,
  workDetails = false,
  onTypingChange
}: AssistantSupportSegmentContentProps): React.ReactElement | null {
  const { segment, key, isStreamingTail } = item

  if (segment.type === 'reasoning') {
    return (
      <ReasoningSegment
        segment={segment}
        disclosureKeys={item.reasoningDisclosureKeys ?? [key]}
        isStreaming={isStreamingTail}
        nestedDisclosure={nestedDisclosure}
        onTypingChange={onTypingChange}
      />
    )
  }

  if (segment.type === 'toolCall') {
    return <ToolCallGroup key={key} items={[item]} fullWidth={fullWidth} nestedDisclosure={nestedDisclosure} workDetails={workDetails} />
  }

  if (segment.type === 'error') {
    return <ErrorMessage key={key} error={segment.error} />
  }

  return null
})
