import type { ContextCompressionInput } from '../context/ContextCompactor'
/**
 * AgentLoopDependencies
 *
 * 放置内容：
 * - `AgentLoop` 运行时真正消费的最小依赖面
 *
 * 业务逻辑边界：
 * - 它只列出 loop 自己直接使用的 bridges / emitter / id&time providers
 * - 它不重复包含 runtime sources 或 host bootstrap
 * - 它由 `AgentRuntime` 负责 wiring
 */
import type { ToolResultNormalizer } from '../tools/result-normalization'
import type { AgentEventEmitter } from '../events/AgentEventEmitter'
import type { AgentStepMaterializer } from '../step/AgentStepMaterializer'
import type { ToolBatchAssembler } from '../tools/ToolBatchAssembler'
import type { ToolExecutorDispatcher } from '../tools/ToolExecutorDispatcher'
import type { ExecutableRequestAdapter } from '../model/ExecutableRequestAdapter'
import type { ModelResponseParser } from '../model/ModelResponseParser'
import type { ModelStreamExecutor } from '../model/ModelStreamExecutor'
import type { LoadedSkillsTranscriptContextProvider } from '../skills/LoadedSkillsTranscriptContextProvider'
import type { LoopIdentityProvider } from './LoopIdentityProvider'
import type { RuntimeClock } from './RuntimeClock'
import type { SteeringMessageSource } from '../steering/SteeringMessageSource'
import type { RuntimeNotificationSource } from '../notifications/RuntimeNotificationSource'

export interface AgentLoopDependencies {
  loopIdentityProvider: LoopIdentityProvider
  toolResultNormalizer?: ToolResultNormalizer
  compressContext?: (input: ContextCompressionInput) => Promise<string>
  runtimeClock: RuntimeClock
  agentStepMaterializer: AgentStepMaterializer
  executableRequestAdapter: ExecutableRequestAdapter
  modelStreamExecutor: ModelStreamExecutor
  modelResponseParser: ModelResponseParser
  toolBatchAssembler: ToolBatchAssembler
  toolExecutorDispatcher: ToolExecutorDispatcher
  loadedSkillsTranscriptContextProvider?: LoadedSkillsTranscriptContextProvider
  steeringMessageSource?: SteeringMessageSource
  runtimeNotificationSource?: RuntimeNotificationSource
  agentEventEmitter: AgentEventEmitter
}
