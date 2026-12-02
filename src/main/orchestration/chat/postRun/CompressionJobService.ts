import { compressionService, type MeasuredCompressionStrategy } from '@main/orchestration/chat/maintenance/MessageCompressionService'
import { chatDb } from '@main/db/chat'
import { createLogger } from '@main/logging/LogService'
import {
  RUN_MAINTENANCE_EVENTS,
  type CompressionDecision,
  type CompressionDecisionReason
} from '@shared/run/maintenance-events'
import { RunEventEmitterFactory } from '@main/orchestration/chat/run/infrastructure'
import { serializeError } from '@main/utils/serializeError'
import { createPostRunEmitter } from './utils'
import type { PostRunJobInput } from './types'

const logger = createLogger('CompressionJobService')

export type CompressionPlan = {
  strategy?: MeasuredCompressionStrategy
  decision: CompressionDecision
}

export class CompressionJobService {
  constructor(
    private readonly emitterFactory = new RunEventEmitterFactory()
  ) {}

  plan(args: PostRunJobInput, config: IAppConfig): CompressionPlan {
    const compressionConfig = config.compression
    const model = args.modelContext.model
    const contextWindowTokens = compressionService.resolveContextWindowTokens(model)
    const triggerTokenRatio = compressionService.resolveTriggerTokenRatio(compressionConfig)
    const thresholdTokenCount = contextWindowTokens
      ? Math.ceil(contextWindowTokens * triggerTokenRatio)
      : undefined

    const decide = (
      reason: CompressionDecisionReason,
      usedTokenCount: number,
      strategy?: MeasuredCompressionStrategy
    ): CompressionPlan => {
      const decision: CompressionDecision = {
        reason,
        usedTokenCount,
        contextWindowTokens,
        thresholdTokenCount,
        triggerTokenRatio
      }

      logger.info('compression.strategy.evaluated', {
        chatId: args.chatEntity.id,
        chatUuid: args.chatEntity.uuid,
        modelId: model.id,
        messageCount: args.messageBuffer.length,
        activeSummaryCount: strategy?.existingSummaries.length ?? 0,
        compressedMessageCount: strategy?.compressedMessageCount ?? 0,
        usedTokenCount,
        contextWindowTokens,
        triggerTokenRatio,
        thresholdTokenCount,
        tokenUsageRatio: contextWindowTokens
          ? Number((usedTokenCount / contextWindowTokens).toFixed(6))
          : undefined,
        shouldCompress: Boolean(strategy),
        decisionReason: reason,
        decisionBasis: 'tokenized_summary_input',
        decisionStage: 'plan'
      })

      return { strategy, decision }
    }

    if (!compressionConfig?.enabled) {
      return decide('disabled', 0)
    }
    if (!compressionConfig.autoCompress) {
      return decide('auto_compress_disabled', 0)
    }

    const chatId = args.chatEntity.id
    if (!chatId) {
      return decide('chat_missing', 0)
    }

    const strategy = compressionService.analyzeCompressionStrategy(
      args.messageBuffer,
      chatDb.getActiveCompressedSummariesByChatId(chatId),
      model,
      compressionConfig
    )

    if (!contextWindowTokens) {
      return decide('context_window_missing', strategy.usedTokenCount, strategy.shouldCompress ? strategy : undefined)
    }
    if (!strategy.shouldCompress) {
      return decide('below_threshold', strategy.usedTokenCount)
    }
    return decide('threshold_reached', strategy.usedTokenCount, strategy)
  }

  async run(args: PostRunJobInput, config: IAppConfig, strategy: MeasuredCompressionStrategy): Promise<void> {
    const compressionConfig = config.compression
    const chatId = args.chatEntity.id
    if (!chatId) {
      return
    }

    const emitter = createPostRunEmitter(this.emitterFactory, args)

    emitter.emit(RUN_MAINTENANCE_EVENTS.COMPRESSION_STARTED, {
      messageCount: args.messageBuffer.length
    })

    try {
      const result = await compressionService.compress({
        chatId,
        chatUuid: args.chatEntity.uuid,
        messages: args.messageBuffer,
        model: args.modelContext.model,
        account: args.modelContext.account,
        providerDefinition: args.modelContext.providerDefinition,
        config: compressionConfig,
        usage: args.usage
      }, strategy)

      if (result.success) {
        emitter.emit(RUN_MAINTENANCE_EVENTS.COMPRESSION_COMPLETED, { result })
        return
      }

      emitter.emit(RUN_MAINTENANCE_EVENTS.COMPRESSION_FAILED, {
        error: {
          name: 'CompressionError',
          message: result.error || 'Compression failed'
        },
        result
      })
    } catch (error) {
      emitter.emit(RUN_MAINTENANCE_EVENTS.COMPRESSION_FAILED, {
        error: serializeError(error)
      })
    }
  }
}
