/**
 * MessageCompressionService - 消息压缩服务
 *
 * 功能：
 * 1. 分析压缩策略（选择需要压缩的消息）
 * 2. 调用 LLM 生成摘要
 * 3. 保存压缩记录到数据库
 * 4. 避免并发压缩
 */

import { compactContext } from '@main/agent/runtime/context/ContextCompactor'
import { RequestTokenizer } from '@main/agent/runtime/context/RequestTokenizer'
import { HIDDEN_MESSAGE_SOURCES, isTransportDeliveryMessage } from '@shared/messages/messageSources'
import type { ChatContextUsage } from '@shared/chat/contextUsage'
import { chatDb } from '@main/db/chat'
import { createLogger } from '@main/logging/LogService'
import { CompressionTranscriptBuilder } from './CompressionTranscriptBuilder'

const DEFAULT_TRIGGER_TOKEN_RATIO = 0.7
const RECENT_MESSAGE_PAIRS_TO_KEEP = 1
const logger = createLogger('MessageCompressionService')

export interface MeasuredCompressionStrategy extends CompressionStrategy {
  usedTokenCount: number
  compressedMessageCount: number
}

export type CompressionJob = {
  chatId: number
  chatUuid: string
  messages: MessageEntity[]
  model: AccountModel
  account: ProviderAccount
  providerDefinition: ProviderDefinition
  config?: CompressionConfig
  usage?: ITokenUsage
}

export class MessageCompressionService {
  private compressionInProgress: Map<number, boolean> = new Map()

  constructor(private readonly transcriptBuilder = new CompressionTranscriptBuilder()) {}

  /**
   * 检查是否需要压缩
   */
  shouldCompress(
    usedTokenCount: number,
    contextWindowTokens: number | undefined,
    config?: CompressionConfig
  ): boolean {
    if (!config || !config.enabled) {
      return false
    }
    if (!contextWindowTokens || contextWindowTokens <= 0) {
      return false
    }

    return usedTokenCount / contextWindowTokens >= this.resolveTriggerTokenRatio(config)
  }

  /**
   * 分析压缩策略
   */
  analyzeCompressionStrategy(
    messages: MessageEntity[],
    existingSummaries: CompressedSummaryEntity[],
    model: AccountModel,
    config?: CompressionConfig
  ): MeasuredCompressionStrategy {
    const measurement = this.measureMessages(messages, existingSummaries, model, config)
    const overThreshold = this.shouldCompress(
      measurement.usedTokenCount,
      measurement.contextWindowTokens,
      config
    )
    const selection = overThreshold
      ? this.selectRecentMessagePairWindow(measurement.remaining.sort((a, b) => a.id! - b.id!))
      : { messagesToCompress: [], messagesToKeep: this.collectMessageIds(measurement.remaining) }

    return {
      ...selection,
      shouldCompress: selection.messagesToCompress.length > 0,
      existingSummaries,
      usedTokenCount: measurement.usedTokenCount,
      compressedMessageCount: measurement.covered.size
    }
  }

  /**
   * 测量当前上下文占用（与压缩判定同一口径，供 UI 复用）
   *
   * 统计未压缩消息的 transcript 以及活跃摘要本身的 token，因此进度与压缩触发不再漂移。
   */
  measureContextUsage(
    chatId: number,
    model: AccountModel,
    messages?: MessageEntity[],
    config?: CompressionConfig
  ): ChatContextUsage {
    const existingSummaries = chatDb.getActiveCompressedSummariesByChatId(chatId)
    const resolvedMessages = messages ?? chatDb.getMessagesByChatId(chatId)
    const { usedTokenCount, contextWindowTokens, triggerTokenRatio, thresholdTokenCount } =
      this.measureMessages(resolvedMessages, existingSummaries, model, config)

    return { usedTokenCount, contextWindowTokens, triggerTokenRatio, thresholdTokenCount }
  }

  /**
   * 活跃摘要自身的 token 计数；缺失时回退到对摘要文本分词
   */
  countActiveSummaryTokens(existingSummaries: CompressedSummaryEntity[], model = 'unknown'): number {
    return existingSummaries.reduce(
      (total, summary) => total + this.resolveSummaryTokenCount(summary, model),
      0
    )
  }

  private measureMessages(
    messages: MessageEntity[],
    existingSummaries: CompressedSummaryEntity[],
    model: AccountModel,
    config?: CompressionConfig
  ): ChatContextUsage & { remaining: MessageEntity[]; covered: Set<number> } {
    const covered = this.buildCompressedIdSet(existingSummaries)
    const remaining = messages.filter(message =>
      message.id && !covered.has(message.id) && !isTransportDeliveryMessage(message.body))
    const messageTokenCount = this.countContextTokens(remaining, model.id)
    const usedTokenCount = messageTokenCount + this.countActiveSummaryTokens(existingSummaries, model.id)
    const contextWindowTokens = this.resolveContextWindowTokens(model)
    const triggerTokenRatio = this.resolveTriggerTokenRatio(config)
    const thresholdTokenCount = contextWindowTokens
      ? Math.ceil(contextWindowTokens * triggerTokenRatio)
      : undefined

    return {
      usedTokenCount,
      contextWindowTokens,
      triggerTokenRatio,
      thresholdTokenCount,
      remaining,
      covered
    }
  }

  private resolveSummaryTokenCount(summary: CompressedSummaryEntity, model: string): number {
    const stored = summary.summaryTokenCount
    if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) {
      return Math.ceil(stored)
    }
    const text = summary.summary
    return typeof text === 'string' && text.length > 0 ? this.estimateTokenCount(text, model) : 0
  }

  /**
   * 估算 token 数量
   */
  estimateTokenCount(text: string, model = 'unknown'): number {
    return new RequestTokenizer(model).count(text)
  }

  countContextTokens(messages: MessageEntity[], model = 'unknown'): number {
    return this.estimateTokenCount(this.transcriptBuilder.build(messages), model)
  }

  resolveContextWindowTokens(model: AccountModel): number | undefined {
    const tokens = model.contextWindowTokens
    if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
      return undefined
    }
    return Math.floor(tokens)
  }

  resolveTriggerTokenRatio(config?: CompressionConfig): number {
    const ratio = config?.triggerTokenRatio
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0) {
      return DEFAULT_TRIGGER_TOKEN_RATIO
    }
    return Math.min(ratio, 1)
  }

  private buildCompressedIdSet(existingSummaries: CompressedSummaryEntity[]): Set<number> {
    const compressedIds = new Set<number>()
    existingSummaries.forEach((summary) => {
      summary.messageIds.forEach((id) => compressedIds.add(id))
    })
    return compressedIds
  }

  private selectRecentMessagePairWindow(messages: MessageEntity[]): {
    messagesToCompress: number[]
    messagesToKeep: number[]
  } {
    const pairs = this.splitIntoMessagePairs(messages)
    const keepStartIndex = Math.max(0, pairs.length - RECENT_MESSAGE_PAIRS_TO_KEEP)
    const compressPairs = pairs.slice(0, keepStartIndex)
    const keepPairs = pairs.slice(keepStartIndex)

    return {
      messagesToCompress: compressPairs.flatMap((pair) => this.collectMessageIds(pair)),
      messagesToKeep: keepPairs.flatMap((pair) => this.collectMessageIds(pair))
    }
  }

  private splitIntoMessagePairs(messages: MessageEntity[]): MessageEntity[][] {
    const pairs: MessageEntity[][] = []
    let currentPair: MessageEntity[] = []
    let currentPairHasVisibleUser = false
    let currentPairHasNonUserMessage = false

    messages.forEach((message) => {
      const isVisibleUserMessage =
        message.body.role === 'user' &&
        (!message.body.source || !HIDDEN_MESSAGE_SOURCES.has(message.body.source))

      if (isVisibleUserMessage) {
        if (currentPair.length > 0 && (currentPairHasVisibleUser || currentPairHasNonUserMessage)) {
          pairs.push(currentPair)
          currentPair = [message]
          currentPairHasNonUserMessage = false
        } else {
          currentPair = [...currentPair, message]
        }
        currentPairHasVisibleUser = true
        return
      }

      if (message.body.role !== 'user') {
        currentPairHasNonUserMessage = true
      }
      currentPair.push(message)
    })

    if (currentPair.length > 0) {
      pairs.push(currentPair)
    }

    return pairs
  }

  private collectMessageIds(messages: MessageEntity[]): number[] {
    return messages
      .map((message) => message.id)
      .filter((id): id is number => typeof id === 'number')
  }

  private buildCumulativeMessageIds(
    existingSummaries: CompressedSummaryEntity[],
    nextMessageIds: number[]
  ): number[] {
    const ids = this.buildCompressedIdSet(existingSummaries)
    nextMessageIds.forEach((id) => ids.add(id))
    return Array.from(ids).sort((a, b) => a - b)
  }

  /**
   * 调用 LLM 生成摘要
   * @param messages 需要压缩的消息
   * @param model 使用的模型
   * @param provider 提供商
   * @param previousSummary 上一次的压缩摘要（如果存在）
   */
  async generateSummary(
    messages: MessageEntity[],
    model: AccountModel,
    account: ProviderAccount,
    providerDefinition: ProviderDefinition,
    previousSummary?: string
  ): Promise<string> {
    return compactContext({
      text: this.transcriptBuilder.build(messages),
      previousSummary,
      requestSpec: {
        adapterPluginId: providerDefinition.adapterPluginId,
        baseUrl: account.apiUrl,
        apiKey: account.apiKey,
        model: model.id,
        contextWindowTokens: model.contextWindowTokens,
        requestOverrides: providerDefinition.requestOverrides
      }
    })
  }

  /**
   * 执行压缩
   */
  async compress(job: CompressionJob, prepared?: MeasuredCompressionStrategy): Promise<CompressionResult> {
    const { chatId, chatUuid, messages, model, account, providerDefinition, config, usage } = job
    if (!config || !config.enabled) {
      return { success: false, error: 'Compression disabled' }
    }
    // 1. 检查是否已在压缩中
    if (this.compressionInProgress.has(chatId)) {
      // console.log(`[Compression] Already compressing chat ${chatId}, skipping`)
      return { success: false, error: 'Already compressing' }
    }

    try {
      // 2. 标记为压缩中
      this.compressionInProgress.set(chatId, true)

      // 3. 获取已有的压缩摘要
      const existingSummaries = chatDb.getActiveCompressedSummariesByChatId(chatId)

      // 4. 分析压缩策略
      // A different maintenance operation may have published a summary since planning.
      const sameCoverage = prepared && prepared.existingSummaries.length === existingSummaries.length
        && existingSummaries.every((summary, index) => summary.id === prepared.existingSummaries[index].id)
      const strategy = sameCoverage ? prepared : this.analyzeCompressionStrategy(messages, existingSummaries, model, config)
      const { usedTokenCount } = strategy
      const contextWindowTokens = this.resolveContextWindowTokens(model)
      const triggerTokenRatio = this.resolveTriggerTokenRatio(config)
      const tokenUsageRatio = contextWindowTokens
        ? Number((usedTokenCount / contextWindowTokens).toFixed(6))
        : undefined
      const thresholdTokenCount = contextWindowTokens
        ? Math.ceil(contextWindowTokens * triggerTokenRatio)
        : undefined
      let decisionReason = 'model_context_window_missing'
      if (contextWindowTokens) {
        decisionReason = strategy.shouldCompress ? 'threshold_reached' : 'below_threshold'
      }

      logger.info('compression.strategy.evaluated', {
        chatId,
        chatUuid,
        modelId: model.id,
        messageCount: messages.length,
        activeSummaryCount: existingSummaries.length,
        compressedMessageCount: strategy.compressedMessageCount,
        uncompressedMessageCount: strategy.messagesToCompress.length + strategy.messagesToKeep.length,
        messagesToCompressCount: strategy.messagesToCompress.length,
        usedTokenCount,
        contextWindowTokens,
        triggerTokenRatio,
        thresholdTokenCount,
        tokenUsageRatio,
        runPromptTokens: usage?.promptTokens,
        runCompletionTokens: usage?.completionTokens,
        runTotalTokens: usage?.totalTokens,
        runPromptCacheHitTokens: usage?.promptCacheHitTokens,
        runPromptCacheMissTokens: usage?.promptCacheMissTokens,
        runPromptCacheWriteTokens: usage?.promptCacheWriteTokens,
        runReasoningTokens: usage?.reasoningTokens,
        decisionBasis: 'tokenized_summary_input',
        shouldCompress: strategy.shouldCompress,
        decisionReason
      })

      if (!strategy.shouldCompress) {
        // console.log('[Compression] No need to compress')
        return {
          success: true,
          usedTokenCount,
          contextWindowTokens,
          triggerTokenRatio,
          error: contextWindowTokens ? 'No need to compress' : 'Model context window tokens missing'
        }
      }

      // 5. 获取需要压缩的消息
      const selectedIds = new Set(strategy.messagesToCompress)
      const messagesToCompress = messages.filter(message => message.id && selectedIds.has(message.id))
      const cumulativeMessageIds = this.buildCumulativeMessageIds(
        existingSummaries,
        strategy.messagesToCompress
      )

      // 6. 获取最新的活跃摘要（如果存在）
      const latestSummary =
        existingSummaries.length > 0 ? existingSummaries[existingSummaries.length - 1] : null

      // 7. 生成摘要（基于旧摘要 + 新消息）
      // console.log(`[Compression] Generating summary for ${messagesToCompress.length} messages`)
      if (latestSummary) {
        // console.log(`[Compression] Using previous summary as context`)
      }
      const summary = await this.generateSummary(
        messagesToCompress,
        model,
        account,
        providerDefinition,
        latestSummary?.summary
      )
      // console.log(`[Compression] Summary: ${summary}`)

      // 8. 估算 token 数量
      const originalTokenCount = this.estimateTokenCount(
        this.transcriptBuilder.build(messagesToCompress)
      )
      const summaryTokenCount = this.estimateTokenCount(summary)
      const compressionRatio = originalTokenCount > 0 ? summaryTokenCount / originalTokenCount : 0

      // 9. 将旧摘要标记为 superseded
      if (latestSummary && latestSummary.id) {
        // console.log(`[Compression] Marking previous summary ${latestSummary.id} as superseded`)
        chatDb.updateCompressedSummaryStatus(latestSummary.id, 'superseded')
      }

      // 10. 保存新的压缩记录
      const summaryEntity: CompressedSummaryEntity = {
        chatId,
        chatUuid,
        messageIds: cumulativeMessageIds,
        startMessageId: Math.min(...cumulativeMessageIds),
        endMessageId: Math.max(...cumulativeMessageIds),
        summary,
        originalTokenCount,
        summaryTokenCount,
        usedTokenCountAtCompression: usedTokenCount,
        compressionRatio,
        compressedAt: Date.now(),
        compressionModel: model.id,
        compressionVersion: 1,
        status: 'active'
      }

      const summaryId = chatDb.saveCompressedSummary(summaryEntity)

      // console.log(`[Compression] Saved summary ${summaryId}, ratio: ${compressionRatio.toFixed(2)}`)

      return {
        success: true,
        summaryId,
        summary,
        messageIds: cumulativeMessageIds,
        originalTokenCount,
        summaryTokenCount,
        usedTokenCount,
        contextWindowTokens,
        triggerTokenRatio,
        compressionRatio
      }
    } catch (error) {
      return {
        success: false,
        error: error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
          ? error.message || 'Unknown error'
          : 'Unknown error'
      }
    } finally {
      // 9. 清除压缩标记
      this.compressionInProgress.delete(chatId)
    }
  }
}

// 导出单例
export const compressionService = new MessageCompressionService()
