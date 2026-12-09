import { toReadyToolCall } from '../tools/ReadyToolCall'
import { createAssistantContextRecord, createToolContextRecord } from '../context/ContextRecords'
/**
 * AgentLoop
 *
 * 放置内容：
 * - 当前 runtime 架构中的核心 loop orchestrator
 * - 负责 request -> stream -> parse -> tools -> model continuation 的循环
 * - 只读写 runtime-native state，不直接操作 chat message
 *
 * 业务逻辑边界：
 * - 输入：AgentLoopInput，以及由 runtime 组装好的 `AgentLoopDependencies`
 * - 输出：AgentLoopResult
 * - 对外只通过 events 广播 step 事实
 *
 * 约束：
 * - 不直接依赖 hosts/chat
 * - 不直接依赖 chatRun/runtime
 * - 不直接依赖 MessageEntity / DatabaseService
 * - 不直接返回 host-facing output
 */
import { createLogger } from '@main/logging/LogService'
import type { AgentLoopDependencies } from './AgentLoopDependencies'
import type { AgentLoopInput } from './AgentLoopInput'
import type {
  AgentLoopFailureInfo,
  AgentLoopResult,
  CompletedAgentLoopResult,
  FailedAgentLoopResult,
  AbortedAgentLoopResult
} from './AgentLoopResult'
import type { AgentStep, AgentStepFailureInfo } from '../step/AgentStep'
import type { AgentStepDraft, AgentStepDraftDelta } from '../step/AgentStepDraft'
import { createInitialModelResponseParserState } from '../model/ModelResponseParser'
import { ContextManager } from '../context/ContextManager'
import type { ToolCallReadyFact } from '../tools/ToolCallReadyFact'
import type { ToolResultFact } from '../tools/ToolResultFact'
import { mergeUsage } from './AgentLoopUsage'
import type { ContextUserRecord } from '../context/ContextRecord'

const logger = createLogger('AgentRuntimeLoop')

const MAX_INCOMPLETE_RESPONSE_RECOVERY_ATTEMPTS = 1
const INCOMPLETE_MODEL_RESPONSE_CODE = 'INCOMPLETE_MODEL_RESPONSE'

export interface AgentLoop {
  run(input: AgentLoopInput, dependencies: AgentLoopDependencies): Promise<AgentLoopResult>
}

const isAbortError = (error: unknown, signal?: AbortSignal): boolean =>
  Boolean(signal?.aborted) || (error instanceof Error && error.name === 'AbortError')

const getErrorCode = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object') {
    return undefined
  }

  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

const toFailureInfo = (error: unknown): AgentLoopFailureInfo => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      code: getErrorCode(error),
      cause: error.cause ? toFailureInfo(error.cause) : undefined
    }
  }

  return {
    message: String(error)
  }
}

const toStepFailureInfo = (error: unknown): AgentStepFailureInfo => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      code: getErrorCode(error)
    }
  }

  return {
    message: String(error)
  }
}

const cloneToolCall = (toolCall: IToolCall): IToolCall => ({
  ...toolCall,
  function: {
    ...toolCall.function
  }
})

const createDraft = (stepId: string, stepIndex: number, startedAt: number): AgentStepDraft => ({
  stepId,
  stepIndex,
  status: 'streaming',
  startedAt,
  updatedAt: startedAt,
  snapshot: {
    content: '',
    toolCalls: []
  }
})

const upsertToolCall = (toolCalls: IToolCall[], toolCall: IToolCall): IToolCall[] => {
  const next = toolCalls.map(cloneToolCall)
  const index = next.findIndex(
    (candidate) =>
      candidate.id === toolCall.id ||
      (toolCall.index !== undefined && candidate.index === toolCall.index)
  )
  if (index >= 0) {
    next[index] = cloneToolCall(toolCall)
    return next
  }
  next.push(cloneToolCall(toolCall))
  return next
}

const applyDeltaToDraft = (
  draft: AgentStepDraft,
  delta: AgentStepDraftDelta,
  toolCallsSnapshot: IToolCall[]
): AgentStepDraft => {
  const nextSnapshot = {
    ...draft.snapshot,
    toolCalls: toolCallsSnapshot
  }

  switch (delta.type) {
    case 'content_delta':
      nextSnapshot.content += delta.content
      break
    case 'reasoning_delta':
      nextSnapshot.reasoning = `${nextSnapshot.reasoning || ''}${delta.reasoning}`
      break
    case 'tool_call_ready':
      nextSnapshot.toolCalls = upsertToolCall(nextSnapshot.toolCalls, delta.toolCall)
      break
    case 'finish_reason':
      nextSnapshot.finishReason = delta.finishReason
      break
    case 'usage_delta':
      nextSnapshot.usage = delta.usage
      break
    case 'response_metadata':
      nextSnapshot.responseId = delta.responseId ?? nextSnapshot.responseId
      nextSnapshot.model = delta.model ?? nextSnapshot.model
      break
    case 'tool_call_started':
      break
  }

  return {
    ...draft,
    updatedAt: delta.timestamp,
    snapshot: nextSnapshot
  }
}

interface ToolCallTiming {
  started: Map<string, number>
  ready: Map<string, number>
}

const timingKeys = (id: string, index?: number): string[] =>
  index === undefined ? [`id:${id}`] : [`id:${id}`, `index:${index}`]

const recordToolTiming = (timing: ToolCallTiming, delta: AgentStepDraftDelta): void => {
  if (delta.type !== 'tool_call_started' && delta.type !== 'tool_call_ready') return
  const started = delta.type === 'tool_call_started'
  const times = started ? timing.started : timing.ready
  const keys = started
    ? timingKeys(delta.toolCallId, delta.toolCallIndex)
    : timingKeys(delta.toolCall.id, delta.toolCall.index)
  for (const key of keys) {
    times.set(key, Math.min(times.get(key) ?? Infinity, delta.timestamp))
  }
}

const collectReadyToolCallFacts = (
  step: AgentStep,
  timing: ToolCallTiming
): ToolCallReadyFact[] =>
  step.toolCalls.map((toolCall) => {
    const keys = timingKeys(toolCall.id, toolCall.index)
    const started = Math.min(...keys.map((key) => timing.started.get(key) ?? Infinity))
    const ready = Math.min(...keys.map((key) => timing.ready.get(key) ?? Infinity))
    return {
      toolCall: cloneToolCall(toolCall),
      startedAt: Number.isFinite(started) ? started : Number.isFinite(ready) ? ready : step.completedAt
    }
  })

const formatBudgetExhaustedMessage = (input: {
  maxSteps: number
  lastStep?: AgentStep
}): string => {
  const lastToolNames = Array.from(
    new Set(
      input.lastStep?.toolCalls.map((toolCall) => toolCall.function.name).filter(Boolean) ?? []
    )
  )

  return [
    `AgentLoop exceeded maxSteps=${input.maxSteps}`,
    `lastStepIndex=${input.lastStep?.stepIndex ?? 'none'}`,
    `lastToolCalls=${lastToolNames.length > 0 ? lastToolNames.join(',') : 'none'}`
  ].join('\n')
}

const hasVisibleAssistantContent = (draft: AgentStepDraft): boolean =>
  draft.snapshot.content.trim().length > 0

const formatIncompleteModelResponseMessage = (input: {
  recoveryAttempts: number
  draft: AgentStepDraft
}): string =>
  'Model stream ended without user-visible content ' +
  `(finishReason=${input.draft.snapshot.finishReason ?? 'missing'}, ` +
  `reasoningCharacters=${input.draft.snapshot.reasoning?.length ?? 0}) ` +
  `after ${input.recoveryAttempts} recovery attempt(s).`

export class DefaultAgentLoop implements AgentLoop {
  async run(input: AgentLoopInput, dependencies: AgentLoopDependencies): Promise<AgentLoopResult> {
    const startedAt = dependencies.runtimeClock.now()
    const configuredMaxSteps = input.execution?.maxSteps
    const maxSteps =
      typeof configuredMaxSteps === 'number' &&
      Number.isFinite(configuredMaxSteps) &&
      configuredMaxSteps >= 1
        ? Math.floor(configuredMaxSteps)
        : 80
    const context = new ContextManager(
      input.records,
      input.requestSpec,
      { id: input.run.runId, timestamp: startedAt },
      {
        compress: dependencies.compressContext,
        executableRequestAdapter: dependencies.executableRequestAdapter,
        prepareRequest: dependencies.modelStreamExecutor.prepareRequest?.bind(
          dependencies.modelStreamExecutor
        )
      }
    )
    let usage: ITokenUsage | undefined
    let lastStableStep: AgentStep | undefined
    let stepIndex = 0
    let incompleteResponseRecoveryAttempts = 0

    while (stepIndex < maxSteps) {
      if (input.signal?.aborted) {
        return this.finalizeAborted({
          startedAt,
          completedAt: dependencies.runtimeClock.now(),
          context,
          usage,
          abortReason: 'Loop aborted before next step started',
          dependencies,
          finalStep: lastStableStep
        })
      }

      const stepId = dependencies.loopIdentityProvider.nextStepId()
      const stepStartedAt = dependencies.runtimeClock.now()
      let draft = createDraft(stepId, stepIndex, stepStartedAt)
      const toolTiming: ToolCallTiming = { started: new Map(), ready: new Map() }

      await dependencies.agentEventEmitter.emitStepStarted({
        stepId,
        stepIndex,
        timestamp: stepStartedAt
      })

      try {
        const execution = await context.prepare(input.signal)
        const responseStream = await dependencies.modelStreamExecutor.execute({
          ...execution,
          signal: input.signal
        })
        let parserState = createInitialModelResponseParserState()

        for await (const chunk of responseStream) {
          if (input.signal?.aborted) {
            return this.finalizeAborted({
              startedAt,
              completedAt: dependencies.runtimeClock.now(),
              context,
              usage: mergeUsage(usage, draft.snapshot.usage),
              abortReason: 'Loop aborted during streaming',
              dependencies,
              finalStep: lastStableStep,
              activeStepId: stepId,
              draftDisposition: 'discarded'
            })
          }

          const parsed = dependencies.modelResponseParser.parse({
            chunk,
            state: parserState,
            toolCalls: draft.snapshot.toolCalls
          })

          parserState = parsed.state
          // Detach changed parser output once per chunk; unchanged calls remain immutable.
          const toolCallsSnapshot = parsed.toolCallsSnapshot === draft.snapshot.toolCalls
            ? draft.snapshot.toolCalls
            : parsed.toolCallsSnapshot.map(cloneToolCall)

          for (const delta of parsed.deltas) {
            recordToolTiming(toolTiming, delta)
            draft = applyDeltaToDraft(draft, delta, toolCallsSnapshot)
            await dependencies.agentEventEmitter.emitStepDelta({
              stepId: draft.stepId,
              stepIndex: draft.stepIndex,
              timestamp: delta.timestamp,
              delta,
              snapshot: draft.snapshot
            })
          }
        }
      } catch (error) {
        usage = mergeUsage(usage, draft.snapshot.usage)
        if (isAbortError(error, input.signal)) {
          return this.finalizeAborted({
            startedAt,
            completedAt: dependencies.runtimeClock.now(),
            context,
            usage,
            abortReason: error instanceof Error ? error.message : 'Loop aborted',
            dependencies,
            finalStep: lastStableStep,
            activeStepId: stepId,
            draftDisposition: 'discarded'
          })
        }

        const completedAt = dependencies.runtimeClock.now()
        const failedDraft: AgentStepDraft & { status: 'failed' } = {
          ...draft,
          status: 'failed',
          updatedAt: completedAt
        }
        const failedStep = dependencies.agentStepMaterializer.materialize({
          draft: failedDraft,
          completedAt,
          failure: toStepFailureInfo(error)
        }) as Extract<AgentStep, { status: 'failed' }>
        await dependencies.agentEventEmitter.emitStepFailed({
          timestamp: completedAt,
          step: failedStep
        })

        return this.finalizeFailed({
          startedAt,
          completedAt,
          context,
          usage,
          failure: toFailureInfo(error),
          dependencies,
          finalStep: lastStableStep
        })
      }

      usage = mergeUsage(usage, draft.snapshot.usage)

      if (draft.snapshot.toolCalls.length === 0 && !hasVisibleAssistantContent(draft)) {
        const nextRecoveryAttempt = incompleteResponseRecoveryAttempts + 1

        const completedAt = dependencies.runtimeClock.now()
        const failure: AgentStepFailureInfo = {
          name: 'IncompleteModelResponseError',
          code: INCOMPLETE_MODEL_RESPONSE_CODE,
          message: formatIncompleteModelResponseMessage({
            recoveryAttempts: incompleteResponseRecoveryAttempts,
            draft
          })
        }
        const failedStep = dependencies.agentStepMaterializer.materialize({
          draft: { ...draft, status: 'failed', updatedAt: completedAt },
          completedAt,
          failure
        }) as Extract<AgentStep, { status: 'failed' }>
        await dependencies.agentEventEmitter.emitStepFailed({ timestamp: completedAt, step: failedStep })

        if (
          nextRecoveryAttempt <= MAX_INCOMPLETE_RESPONSE_RECOVERY_ATTEMPTS &&
          stepIndex + 1 < maxSteps
        ) {
          incompleteResponseRecoveryAttempts = nextRecoveryAttempt
          logger.warn('response.incomplete_retry_scheduled', {
            runId: input.run.runId,
            stepId,
            stepIndex,
            recoveryAttempt: nextRecoveryAttempt,
            maxRecoveryAttempts: MAX_INCOMPLETE_RESPONSE_RECOVERY_ATTEMPTS,
            finishReason: draft.snapshot.finishReason,
            reasoningCharacters: draft.snapshot.reasoning?.length ?? 0
          })
          stepIndex += 1
          continue
        }

        return this.finalizeFailed({
          startedAt,
          completedAt,
          context,
          usage,
          failure,
          dependencies,
          finalStep: lastStableStep
        })
      }

      incompleteResponseRecoveryAttempts = 0
      const completedAt = dependencies.runtimeClock.now()
      const completedDraft: AgentStepDraft & { status: 'completed' } = {
        ...draft,
        status: 'completed',
        updatedAt: completedAt
      }
      const step = dependencies.agentStepMaterializer.materialize({
        draft: completedDraft,
        completedAt
      }) as Extract<AgentStep, { status: 'completed' }>
      lastStableStep = step

      await dependencies.agentEventEmitter.emitStepCompleted({
        timestamp: completedAt,
        step
      })

      const assistantRecord = createAssistantContextRecord({
        recordId: dependencies.loopIdentityProvider.nextTranscriptRecordId(),
        timestamp: completedAt,
        step
      })
      context.append([assistantRecord], completedAt)

      if (step.toolCalls.length === 0) {
        const steered =
          stepIndex + 1 < maxSteps
            ? await this.consumeSteeringMessage(context, dependencies)
            : false
        const notified =
          stepIndex + 1 < maxSteps
            ? this.consumeRuntimeNotifications(context, dependencies)
            : false
        if (steered || notified) {
          stepIndex += 1
          continue
        }
        return this.finalizeCompleted({
          startedAt,
          completedAt,
          context,
          usage,
          finalStep: step,
          dependencies
        })
      }

      const readyToolCalls = collectReadyToolCallFacts(step, toolTiming).map(toReadyToolCall)
      const batchCreatedAt = dependencies.runtimeClock.now()
      const batch = dependencies.toolBatchAssembler.assemble({
        stepId: step.stepId,
        createdAt: batchCreatedAt,
        readyToolCalls
      })
      const outcome = await dependencies.toolExecutorDispatcher.dispatch(batch)

      if (outcome.status === 'completed') {
        const records = [
          ...this.materializeToolResultRecords(
            outcome.results,
            dependencies,
            dependencies.runtimeClock.now()
          ),
          ...(await this.materializeLoadedSkillsContextRecords(outcome.results, dependencies))
        ]
        if (records.length > 0) {
          context.append(records, dependencies.runtimeClock.now())
        }
        if (stepIndex + 1 < maxSteps) {
          await this.consumeSteeringMessage(context, dependencies)
          this.consumeRuntimeNotifications(context, dependencies)
        }
        stepIndex += 1
        continue
      }

      if (outcome.partialResults?.length) {
        const records = this.materializeToolResultRecords(
          outcome.partialResults,
          dependencies,
          dependencies.runtimeClock.now()
        )
        if (records.length > 0) {
          context.append(records, dependencies.runtimeClock.now())
        }
      }

      if (outcome.status === 'aborted') {
        return this.finalizeAborted({
          startedAt,
          completedAt: dependencies.runtimeClock.now(),
          context,
          usage,
          abortReason: outcome.abortReason,
          dependencies,
          finalStep: step,
          activeStepId: step.stepId,
          draftDisposition: outcome.partialResults?.length ? 'materialized_partial' : 'discarded'
        })
      }

      return this.finalizeFailed({
        startedAt,
        completedAt: dependencies.runtimeClock.now(),
        context,
        usage,
        failure: outcome.failure,
        dependencies,
        finalStep: step
      })
    }

    logger.warn('budget.exhausted', {
      runId: input.run.runId,
      maxSteps,
      lastStepId: lastStableStep?.stepId,
      lastStepIndex: lastStableStep?.stepIndex,
      lastStepStatus: lastStableStep?.status
    })

    return this.finalizeFailed({
      startedAt,
      completedAt: dependencies.runtimeClock.now(),
      context,
      usage,
      failure: {
        message: formatBudgetExhaustedMessage({
          maxSteps,
          lastStep: lastStableStep
        })
      },
      dependencies,
      finalStep: lastStableStep
    })
  }

  private materializeToolResultRecords(
    results: ToolResultFact[],
    dependencies: AgentLoopDependencies,
    timestamp: number
  ): ReturnType<typeof createToolContextRecord>[] {
    return results.map((result) =>
      createToolContextRecord({
        recordId: dependencies.loopIdentityProvider.nextTranscriptRecordId(),
        timestamp,
        result
      })
    )
  }

  private async consumeSteeringMessage(
    context: ContextManager,
    dependencies: AgentLoopDependencies
  ): Promise<boolean> {
    const message = dependencies.steeringMessageSource?.take()
    if (!message) {
      return false
    }

    const timestamp = dependencies.runtimeClock.now()
    const record: ContextUserRecord = {
      recordId: dependencies.loopIdentityProvider.nextTranscriptRecordId(),
      kind: 'user',
      timestamp,
      content: [...message.content]
    }
    context.append([record], timestamp)

    await dependencies.agentEventEmitter.emitSteeringConsumed({
      timestamp,
      message
    })

    const steeringContext = await dependencies.steeringMessageSource?.resolveContext?.(message)
    if (steeringContext) {
      const contextTimestamp = dependencies.runtimeClock.now()
      context.append(
        [
          {
            recordId: dependencies.loopIdentityProvider.nextTranscriptRecordId(),
            kind: 'user',
            timestamp: contextTimestamp,
            source: steeringContext.source,
            content: [...steeringContext.content]
          }
        ],
        contextTimestamp
      )
    }

    dependencies.steeringMessageSource?.acknowledge(message.queueItemId)
    return true
  }

  private consumeRuntimeNotifications(
    context: ContextManager,
    dependencies: AgentLoopDependencies
  ): boolean {
    const notifications = dependencies.runtimeNotificationSource?.drain() ?? []
    if (notifications.length === 0) {
      return false
    }

    const timestamp = dependencies.runtimeClock.now()
    const records: ContextUserRecord[] = notifications.map((notification) => ({
      recordId: dependencies.loopIdentityProvider.nextTranscriptRecordId(),
      kind: 'user',
      timestamp,
      source: notification.source,
      content: [...notification.content]
    }))
    context.append(records, timestamp)
    return true
  }

  private async materializeLoadedSkillsContextRecords(
    results: ToolResultFact[],
    dependencies: AgentLoopDependencies
  ): Promise<ContextUserRecord[]> {
    if (!dependencies.loadedSkillsTranscriptContextProvider) {
      return []
    }

    const record = await dependencies.loadedSkillsTranscriptContextProvider.build({
      results,
      recordId: dependencies.loopIdentityProvider.nextTranscriptRecordId(),
      timestamp: dependencies.runtimeClock.now()
    })

    return record ? [record] : []
  }

  private async finalizeCompleted(input: {
    startedAt: number
    completedAt: number
    context: ContextManager
    usage?: ITokenUsage
    finalStep: AgentStep
    dependencies: AgentLoopDependencies
  }): Promise<CompletedAgentLoopResult> {
    const result: CompletedAgentLoopResult = {
      status: 'completed',
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      transcript: input.context.snapshot(),
      usage: input.usage,
      finalStep: input.finalStep
    }

    await input.dependencies.agentEventEmitter.emitLoopCompleted({
      timestamp: input.completedAt,
      result
    })

    return result
  }

  private async finalizeFailed(input: {
    startedAt: number
    completedAt: number
    context: ContextManager
    usage?: ITokenUsage
    failure: AgentLoopFailureInfo
    dependencies: AgentLoopDependencies
    finalStep?: AgentStep
  }): Promise<FailedAgentLoopResult> {
    const result: FailedAgentLoopResult = {
      status: 'failed',
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      transcript: input.context.snapshot(),
      usage: input.usage,
      failure: input.failure,
      finalStep: input.finalStep
    }

    await input.dependencies.agentEventEmitter.emitLoopFailed({
      timestamp: input.completedAt,
      result
    })

    return result
  }

  private async finalizeAborted(input: {
    startedAt: number
    completedAt: number
    context: ContextManager
    usage?: ITokenUsage
    abortReason: string
    dependencies: AgentLoopDependencies
    finalStep?: AgentStep
    activeStepId?: string
    draftDisposition?: 'discarded' | 'materialized_partial'
  }): Promise<AbortedAgentLoopResult> {
    const result: AbortedAgentLoopResult = {
      status: 'aborted',
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      transcript: input.context.snapshot(),
      usage: input.usage,
      abortReason: input.abortReason,
      finalStep: input.finalStep
    }

    await input.dependencies.agentEventEmitter.emitLoopAborted({
      timestamp: input.completedAt,
      result,
      activeStepId: input.activeStepId,
      draftDisposition: input.draftDisposition
    })

    return result
  }
}
