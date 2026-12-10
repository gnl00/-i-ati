import { memo, type ReactNode } from 'react'
import type {
  SupportLeafRenderUnit
} from '../model/assistantSupportGrouping'
import type { SupportRenderUnit, SupportSegmentRenderItem } from '../model/assistantMessageMapper'
import { AssistantSupportSegmentContent } from './AssistantSupportSegmentContent'
import {
  areSupportSegmentRenderItemListsEqual,
  areSupportSegmentRenderItemsEqual
} from '../model/supportSegmentEquality'
import { ToolCallGroup } from '../toolcall/ToolCallGroup'

const AssistantSupportSegmentItem = memo(({
  item,
  fullWidth = false,
  nestedDisclosure = false,
  workDetails = false,
  onTypingChange
}: {
  item: SupportSegmentRenderItem
  fullWidth?: boolean
  nestedDisclosure?: boolean
  workDetails?: boolean
  onTypingChange?: () => void
}) => (
  <AssistantSupportSegmentContent
    item={item}
    fullWidth={fullWidth}
    nestedDisclosure={nestedDisclosure}
    workDetails={workDetails}
    onTypingChange={onTypingChange}
  />
), (prevProps, nextProps) => (
  prevProps.fullWidth === nextProps.fullWidth
  && prevProps.nestedDisclosure === nextProps.nestedDisclosure
  && prevProps.workDetails === nextProps.workDetails
  && prevProps.onTypingChange === nextProps.onTypingChange
  && areSupportSegmentRenderItemsEqual(prevProps.item, nextProps.item)
))
AssistantSupportSegmentItem.displayName = 'AssistantSupportSegmentItem'

const areSupportRenderUnitsEqual = (
  previous: SupportRenderUnit[],
  next: SupportRenderUnit[]
): boolean => {
  if (previous.length !== next.length) return false

  return previous.every((unit, index) => {
    const nextUnit = next[index]
    if (unit.type !== nextUnit.type || unit.key !== nextUnit.key || unit.order !== nextUnit.order) {
      return false
    }

    if (unit.type === 'single' && nextUnit.type === 'single') {
      return areSupportSegmentRenderItemsEqual(unit.item, nextUnit.item)
    }

    if (unit.type === 'toolGroup' && nextUnit.type === 'toolGroup') {
      return areSupportSegmentRenderItemListsEqual(unit.items, nextUnit.items)
    }


    return false
  })
}

const AssistantSupportLeafUnit = memo(({
  unit,
  fullWidth = false,
  nestedDisclosure = false,
  workDetails = false,
  onTypingChange
}: {
  unit: SupportLeafRenderUnit
  fullWidth?: boolean
  nestedDisclosure?: boolean
  workDetails?: boolean
  onTypingChange?: () => void
}) => {
  if (unit.type === 'toolGroup') {
    return (
      <ToolCallGroup
        items={unit.items}
        fullWidth={fullWidth}
        nestedDisclosure={nestedDisclosure}
        workDetails={workDetails}
      />
    )
  }

  return (
    <AssistantSupportSegmentItem
      item={unit.item}
      fullWidth={fullWidth}
      nestedDisclosure={nestedDisclosure}
      workDetails={workDetails}
      onTypingChange={onTypingChange}
    />
  )
}, (prevProps, nextProps) => (
  prevProps.fullWidth === nextProps.fullWidth
  && prevProps.nestedDisclosure === nextProps.nestedDisclosure
  && prevProps.workDetails === nextProps.workDetails
  && prevProps.onTypingChange === nextProps.onTypingChange
  && areSupportRenderUnitsEqual([prevProps.unit], [nextProps.unit])
))
AssistantSupportLeafUnit.displayName = 'AssistantSupportLeafUnit'

interface AssistantSupportSegmentListProps {
  nestedDisclosure?: boolean
  workDetails?: boolean
  units: SupportRenderUnit[]
  onTypingChange?: () => void
}

const AssistantSupportSegmentListComponent = ({
  units,
  onTypingChange,
  nestedDisclosure = false,
  workDetails = false
}: AssistantSupportSegmentListProps): ReactNode => {
  const usedReasoningKeys = new Set<string>()
  return units.map((unit) => {
    let key = unit.key
    const logicalKey = workDetails && unit.type === 'single' && unit.item.reasoningDisclosureKeys?.[0]
    if (logicalKey && logicalKey !== key && !usedReasoningKeys.has(logicalKey)) {
      usedReasoningKeys.add(logicalKey)
      key = `reasoning:${logicalKey}`
    }

    return (
      <div key={key} style={{ order: unit.order }}>
        <AssistantSupportLeafUnit
          unit={unit}
          fullWidth={nestedDisclosure}
          nestedDisclosure={nestedDisclosure}
          workDetails={workDetails}
          onTypingChange={onTypingChange}
        />
      </div>
    )
  })
}

export const AssistantSupportSegmentList = memo(AssistantSupportSegmentListComponent, (prevProps, nextProps) => (
  prevProps.onTypingChange === nextProps.onTypingChange
  && prevProps.nestedDisclosure === nextProps.nestedDisclosure
  && prevProps.workDetails === nextProps.workDetails
  && areSupportRenderUnitsEqual(prevProps.units, nextProps.units)
))
AssistantSupportSegmentList.displayName = 'AssistantSupportSegmentList'
