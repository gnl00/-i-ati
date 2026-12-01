import { compressionService, type MeasuredCompressionStrategy } from '@main/orchestration/chat/maintenance/MessageCompressionService'
import { chatDb } from '@main/db/chat'
import { RUN_MAINTENANCE_EVENTS } from '@shared/run/maintenance-events'
import { RunEventEmitterFactory } from '@main/orchestration/chat/run/infrastructure'
import { serializeError } from '@main/utils/serializeError'
import { createPostRunEmitter } from './utils'
import type { PostRunJobInput } from './types'

export class CompressionJobService {
  constructor(
    private readonly emitterFactory = new RunEventEmitterFactory()
  ) {}

  plan(args: PostRunJobInput, config: IAppConfig): MeasuredCompressionStrategy | undefined {
    const compressionConfig = config.compression
    if (!compressionConfig?.enabled || !compressionConfig.autoCompress || !args.chatEntity.id) {
      return undefined
    }

    const strategy = compressionService.analyzeCompressionStrategy(
      args.messageBuffer,
      chatDb.getActiveCompressedSummariesByChatId(args.chatEntity.id),
      args.modelContext.model,
      compressionConfig
    )
    return strategy.shouldCompress ? strategy : undefined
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
