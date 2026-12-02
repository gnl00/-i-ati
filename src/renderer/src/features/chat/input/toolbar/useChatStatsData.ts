import type { ChatContextUsage } from '@shared/chat/contextUsage'
import { getChatSkills } from '@renderer/infrastructure/persistence/ChatSkillRepository'
import { getChatContextUsage } from '@renderer/infrastructure/persistence/ChatContextUsageRepository'
import { getCompressedSummariesByChatId } from '@renderer/infrastructure/persistence/CompressedSummaryRepository'
import React from 'react'

type ChatStatsPersistenceData = {
  chatId: number | null
  activeSkills: string[]
  compressionCount: number
  activeCompressedMessageIds: Set<number>
  loading: boolean
  hasSnapshot: boolean
}

type SkillsState = {
  chatId: number | null
  activeSkills: string[]
  loading: boolean
}

type SummariesState = {
  chatId: number | null
  compressionCount: number
  activeCompressedMessageIds: Set<number>
  loading: boolean
  hasSnapshot: boolean
}

const EMPTY_SKILLS_STATE: SkillsState = {
  chatId: null,
  activeSkills: [],
  loading: false
}

const EMPTY_SUMMARIES_STATE: SummariesState = {
  chatId: null,
  compressionCount: 0,
  activeCompressedMessageIds: new Set(),
  loading: false,
  hasSnapshot: false
}

function collectActiveCompressedMessageIds(
  summaries: CompressedSummaryEntity[]
): Set<number> {
  const activeCompressedMessageIds = new Set<number>()
  summaries
    .filter(summary => summary.status === 'active')
    .forEach(summary => {
      summary.messageIds.forEach(id => activeCompressedMessageIds.add(id))
    })
  return activeCompressedMessageIds
}

export function useChatStatsData(
  chatId: number | null,
  compressionSummaryRevision: number,
  chatSkillsRevision = 0
): ChatStatsPersistenceData {
  const skillsRequestSequenceRef = React.useRef(0)
  const summariesRequestSequenceRef = React.useRef(0)
  const [skillsState, setSkillsState] = React.useState<SkillsState>(EMPTY_SKILLS_STATE)
  const [summariesState, setSummariesState] = React.useState<SummariesState>(
    EMPTY_SUMMARIES_STATE
  )

  React.useEffect(() => {
    const requestSequence = skillsRequestSequenceRef.current + 1
    skillsRequestSequenceRef.current = requestSequence

    if (!chatId) {
      setSkillsState(EMPTY_SKILLS_STATE)
      return
    }

    setSkillsState(previous => previous.chatId === chatId
      ? { ...previous, loading: true }
      : {
        chatId,
        activeSkills: [],
        loading: true
      })

    void getChatSkills(chatId)
      .then(activeSkills => {
        if (skillsRequestSequenceRef.current !== requestSequence) {
          return
        }
        setSkillsState({
          chatId,
          activeSkills,
          loading: false
        })
      })
      .catch(() => {
        if (skillsRequestSequenceRef.current !== requestSequence) {
          return
        }
        setSkillsState(previous => ({
          chatId,
          activeSkills: previous.chatId === chatId ? previous.activeSkills : [],
          loading: false
        }))
      })
  }, [chatId, chatSkillsRevision])

  React.useEffect(() => {
    const requestSequence = summariesRequestSequenceRef.current + 1
    summariesRequestSequenceRef.current = requestSequence

    if (!chatId) {
      setSummariesState(EMPTY_SUMMARIES_STATE)
      return
    }

    setSummariesState(previous => previous.chatId === chatId
      ? { ...previous, loading: true }
      : {
        ...EMPTY_SUMMARIES_STATE,
        chatId,
        loading: true
      })

    void getCompressedSummariesByChatId(chatId)
      .then(summaries => {
        if (summariesRequestSequenceRef.current !== requestSequence) {
          return
        }
        setSummariesState({
          chatId,
          compressionCount: summaries.length,
          activeCompressedMessageIds: collectActiveCompressedMessageIds(summaries),
          loading: false,
          hasSnapshot: true
        })
      })
      .catch(() => {
        if (summariesRequestSequenceRef.current !== requestSequence) {
          return
        }
        setSummariesState(previous => previous.chatId === chatId
          ? { ...previous, loading: false }
          : {
            ...EMPTY_SUMMARIES_STATE,
            chatId
          })
      })
  }, [chatId, compressionSummaryRevision])

  const currentSkills = skillsState.chatId === chatId
    ? skillsState
    : { ...EMPTY_SKILLS_STATE, chatId }
  const currentSummaries = summariesState.chatId === chatId
    ? summariesState
    : { ...EMPTY_SUMMARIES_STATE, chatId }

  return {
    chatId,
    activeSkills: currentSkills.activeSkills,
    compressionCount: currentSummaries.compressionCount,
    activeCompressedMessageIds: currentSummaries.activeCompressedMessageIds,
    loading: currentSkills.loading || currentSummaries.loading,
    hasSnapshot: currentSummaries.hasSnapshot
  }
}

type ChatContextUsageState = {
  chatId: number | null
  requestKey: string
  usage?: ChatContextUsage
  loading: boolean
}

const EMPTY_CONTEXT_USAGE_STATE: ChatContextUsageState = {
  chatId: null,
  requestKey: '',
  loading: false
}

export type UseChatContextUsageInput = {
  chatId: number | null
  accountId?: string
  modelId?: string
  /** Refetch when an active compaction summary replaces the covered history. */
  compressionSummaryRevision?: number
  /** Refetch when the panel opens or an earlier run finished. */
  refreshKey?: number
  /** Suspends refetching while a run is streaming; the last measurement stays visible. */
  enabled?: boolean
}

/**
 * 读取主进程测得的上下文占用
 *
 * 只在 chatId、活跃摘要 revision、面板打开或 run 结束时刷新，
 * 不在流式输出时重新分词。
 */
export function useChatContextUsage({
  chatId,
  accountId,
  modelId,
  compressionSummaryRevision = 0,
  refreshKey = 0,
  enabled = true
}: UseChatContextUsageInput): { usage?: ChatContextUsage; loading: boolean } {
  const requestSequenceRef = React.useRef(0)
  const [usageState, setUsageState] = React.useState<ChatContextUsageState>(EMPTY_CONTEXT_USAGE_STATE)

  const requestKey = `${accountId ?? ''}:${modelId ?? ''}`

  React.useEffect(() => {
    const requestSequence = requestSequenceRef.current + 1
    requestSequenceRef.current = requestSequence

    if (!chatId || !modelId) {
      setUsageState(EMPTY_CONTEXT_USAGE_STATE)
      return
    }
    if (!enabled) {
      return
    }

    setUsageState(previous => previous.chatId === chatId && previous.requestKey === requestKey
      ? { ...previous, loading: true }
      : { chatId, requestKey, loading: true })

    void getChatContextUsage({ chatId, modelId, accountId })
      .then(usage => {
        if (requestSequenceRef.current !== requestSequence) {
          return
        }
        setUsageState({ chatId, requestKey, usage: usage ?? undefined, loading: false })
      })
      .catch(() => {
        if (requestSequenceRef.current !== requestSequence) {
          return
        }
        setUsageState(previous => previous.chatId === chatId && previous.requestKey === requestKey
          ? { ...previous, loading: false }
          : { chatId, requestKey, loading: false })
      })
  }, [accountId, chatId, compressionSummaryRevision, enabled, modelId, refreshKey, requestKey])

  const currentUsage = usageState.chatId === chatId ? usageState : EMPTY_CONTEXT_USAGE_STATE

  return { usage: currentUsage.usage, loading: currentUsage.loading }
}
