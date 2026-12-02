export type ChatStatsStatus =
  | 'enabled'
  | 'compacting'
  | 'disabled'
  | 'context-unavailable'

type ChatStatsMessage = Pick<MessageEntity, 'id' | 'tokens' | 'body'>

export type ChatStatsModel = {
  status: ChatStatsStatus
  /** Cumulative tokens consumed by the run(s) in this transcript, not context occupancy. */
  runTokens: number
  /** Live context occupancy measured by the main process (compactor parity). */
  contextUsedTokens?: number
  contextWindowTokens?: number
  thresholdTokens?: number
  triggerTokenRatio: number
  progressToCompact?: number
  toolCallCount: number
  toolResultCount: number
}

type BuildChatStatsModelInput = {
  messages: ChatStatsMessage[]
  contextUsedTokens?: number
  contextWindowTokens?: number
  triggerTokenRatio?: number
  autoCompactEnabled: boolean
  compressionPending: boolean
}

const DEFAULT_TRIGGER_TOKEN_RATIO = 0.7

function positiveFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

function resolveTriggerTokenRatio(value: unknown): number {
  const ratio = positiveFiniteNumber(value)
  return ratio ? Math.min(ratio, 1) : DEFAULT_TRIGGER_TOKEN_RATIO
}

function nonNegativeFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

function resolveContextWindowTokens(value: unknown): number | undefined {
  const tokens = positiveFiniteNumber(value)
  if (!tokens) {
    return undefined
  }

  const flooredTokens = Math.floor(tokens)
  return flooredTokens > 0 ? flooredTokens : undefined
}

export function buildChatStatsModel({
  messages,
  contextUsedTokens,
  contextWindowTokens,
  triggerTokenRatio,
  autoCompactEnabled,
  compressionPending
}: BuildChatStatsModelInput): ChatStatsModel {
  const normalizedContextWindowTokens = resolveContextWindowTokens(contextWindowTokens)
  const normalizedTriggerTokenRatio = resolveTriggerTokenRatio(triggerTokenRatio)
  const normalizedContextUsedTokens = nonNegativeFiniteNumber(contextUsedTokens)

  let runTokens = 0
  let toolCallCount = 0
  let toolResultCount = 0

  messages.forEach(message => {
    runTokens += positiveFiniteNumber(message.tokens) ?? 0

    if (message.body.role === 'tool') {
      toolResultCount += 1
    }
    toolCallCount += (message.body.segments ?? [])
      .filter(segment => segment.type === 'toolCall')
      .length
  })

  const thresholdTokens = normalizedContextWindowTokens
    ? Math.ceil(normalizedContextWindowTokens * normalizedTriggerTokenRatio)
    : undefined
  const progressToCompact = thresholdTokens !== undefined && normalizedContextUsedTokens !== undefined
    ? Math.min(normalizedContextUsedTokens / thresholdTokens, 1)
    : undefined

  let status: ChatStatsStatus = 'enabled'
  if (!autoCompactEnabled) {
    status = 'disabled'
  } else if (!normalizedContextWindowTokens) {
    status = 'context-unavailable'
  } else if (compressionPending) {
    status = 'compacting'
  }

  return {
    status,
    runTokens,
    contextUsedTokens: normalizedContextUsedTokens,
    contextWindowTokens: normalizedContextWindowTokens,
    thresholdTokens,
    triggerTokenRatio: normalizedTriggerTokenRatio,
    progressToCompact,
    toolCallCount,
    toolResultCount
  }
}

const compactTokenFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1
})
const progressPercentFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1
})

export function formatCompactTokenCount(value: number): string {
  return compactTokenFormatter.format(value)
}

export function formatProgressPercent(progress: number | undefined): string {
  if (progress === undefined) {
    return '—'
  }

  return `${progressPercentFormatter.format(progress * 100)}%`
}
