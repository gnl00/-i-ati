/**
 * Chat context usage contracts shared by the main process, the preload bridge
 * and the renderer.
 *
 * `usedTokenCount` uses the compression planner's measurement: the tokenized
 * transcript of uncompressed messages plus the active compacted summary. It is
 * NOT the cumulative `messages.tokens` sum of a run.
 */
export type ChatContextUsage = {
  usedTokenCount: number
  contextWindowTokens?: number
  triggerTokenRatio: number
  thresholdTokenCount?: number
}

export type ChatContextUsageRequest = {
  chatId: number
  modelId: string
  /** Disambiguates model ids that exist in more than one provider account. */
  accountId?: string
}
