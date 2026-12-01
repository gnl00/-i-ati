/**
 * ToolExecutorDispatcher
 *
 * 放置内容：
 * - AgentLoop 侧看到的最小工具执行分发接口
 *
 * 业务逻辑边界：
 * - loop 只知道“给我一个 batch，我返回稳定的 dispatch outcome”
 * - 具体走 embedded tools、MCP 还是别的通道，由 dispatcher 后面的实现决定
 * - dispatcher 负责执行，不负责定义 confirmation policy
 * - loop 在收到 `completed` outcome 后，应把 tool result 回传模型，由模型决定下一步
 * - dispatcher 如果自身进入 failed / aborted，loop 应转入 terminal decision
 * - 执行过程中的 progress 事实应通过 events 广播，不直接写 transcript
 */
import { formatToolResultForModel } from './ToolResultContentProjector'
import type { ToolResultNormalizer } from './result-normalization'
import type { ToolBatch } from './ToolBatch'
import type { ToolDispatchOutcome } from './ToolDispatchOutcome'
import type { AgentEventEmitter } from '../events/AgentEventEmitter'
import { ToolExecutor } from '@main/agent/tools'
import type { ToolCallProps } from '@main/agent/contracts'
import type { ToolResultFact, ToolDeniedFact, ToolFailureFact } from './ToolResultFact'
import type { ToolExecutionProgress, ToolExecutionResult } from '@main/agent/tools'
import type { RuntimeClock } from '../loop/RuntimeClock'
import { createToolFailure } from '@shared/tools/toolFailure'

const getErrorCode = (error: Error): string | undefined => {
  const code = (error as Error & { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

export interface ToolExecutorDispatcher {
  dispatch(batch: ToolBatch): Promise<ToolDispatchOutcome>
}

export interface ToolExecutionProgressContext {
  onProgress: (progress: ToolExecutionProgress) => void
}

export interface DefaultToolExecutorDispatcherOptions {
  toolResultNormalizer?: ToolResultNormalizer
  agentEventEmitter?: AgentEventEmitter
  signal?: AbortSignal
  runtimeClock: RuntimeClock
  executeToolCalls?: (
    calls: ToolCallProps[],
    context: ToolExecutionProgressContext
  ) => Promise<ToolExecutionResult[]>
  abortedResultDisposition?: 'terminal' | 'non_terminal'
  requestConfirmation?: (input: {
    stepId: string
    toolCallId: string
    toolCallIndex: number
    toolName: string
    arguments: string
    policy: Extract<ToolBatch['calls'][number]['confirmationPolicy'], { mode: 'required' }>
  }) => Promise<{ approved: boolean; reason?: string; arguments?: string }>
}

const toToolCallProps = (call: ToolBatch['calls'][number]): ToolCallProps => ({
  id: call.toolCallId,
  index: call.index,
  function: call.name,
  args: call.arguments
})

const toDeniedFact = (call: ToolBatch['calls'][number]): ToolDeniedFact => {
  if (call.confirmationPolicy.mode !== 'required') {
    throw new Error('Cannot materialize denied result for tool without confirmation policy')
  }

  return {
    stepId: call.stepId,
    toolCallId: call.toolCallId,
    toolCallIndex: call.index,
    toolName: call.name,
    status: 'denied',
    content: null,
    error: {
      message: call.confirmationPolicy.deniedResult.message,
      code: call.confirmationPolicy.deniedResult.code
    },
    failure: createToolFailure({
      category: 'policy',
      code: call.confirmationPolicy.deniedResult.code || 'TOOL_APPROVAL_DENIED',
      message: 'Tool execution was denied by the approval policy.',
      recovery: {
        action: 'change_strategy',
        message: 'Use an allowed operation or obtain approval for the requested tool call.'
      }
    })
  }
}

const resolveToolResultTiming = (
  call: ToolBatch['calls'][number],
  result: ToolExecutionResult,
  completedAt: number,
  executionStartedAt?: number
): Pick<ToolResultFact, 'cost' | 'latencyCost' | 'executionStartedAt'> => ({
  cost: result.cost,
  ...(typeof call.startedAt === 'number'
    ? { latencyCost: Math.max(0, completedAt - call.startedAt) }
    : {}),
  ...(typeof executionStartedAt === 'number' ? { executionStartedAt } : {})
})

const toToolResultFact = (
  call: ToolBatch['calls'][number],
  result: ToolExecutionResult,
  completedAt: number,
  executionStartedAt?: number
): ToolResultFact => {
  const timing = resolveToolResultTiming(call, result, completedAt, executionStartedAt)

  if (result.status === 'success') {
    return {
      stepId: call.stepId,
      toolCallId: result.id,
      toolCallIndex: result.index,
      toolName: result.name,
      ...timing,
      status: 'success',
      content: result.content,
      ...(result.modelContent !== undefined
        ? {
            modelContent: formatToolResultForModel({
              content: result.modelContent,
              failure: result.failure
            }),
            ...(result.modelContentKind !== undefined
              ? { modelContentKind: result.modelContentKind }
              : {})
          }
        : {}),
      failure: result.failure
    }
  }

  if (result.status === 'aborted') {
    return {
      stepId: call.stepId,
      toolCallId: result.id,
      toolCallIndex: result.index,
      toolName: result.name,
      ...timing,
      status: 'aborted',
      content: result.content,
      error: result.error
        ? {
            name: result.error.name,
            message: result.error.message,
            code: getErrorCode(result.error)
          }
        : undefined,
      failure: result.failure
    }
  }

  return {
    stepId: call.stepId,
    toolCallId: result.id,
    toolCallIndex: result.index,
    toolName: result.name,
    ...timing,
    status: result.status,
    content: result.content,
    error: result.error
      ? {
          name: result.error.name,
          message: result.error.message,
          code: getErrorCode(result.error)
        }
      : undefined,
    failure: result.failure
  }
}

type CallExecutionOutcome = {
  result: ToolResultFact
  terminalOutcome?: (batch: ToolBatch, results: ToolResultFact[]) => ToolDispatchOutcome
}

const isConcurrentFetch = (call: ToolBatch['calls'][number]): boolean =>
  call.name === 'web_fetch' && call.confirmationPolicy.mode === 'not_required'

export class DefaultToolExecutorDispatcher implements ToolExecutorDispatcher {
  constructor(private readonly options: DefaultToolExecutorDispatcherOptions) {}

  async dispatch(batch: ToolBatch): Promise<ToolDispatchOutcome> {
    const results: ToolResultFact[] = []

    for (let callIndex = 0; callIndex < batch.calls.length; callIndex += 1) {
      if (this.options.signal?.aborted) {
        return {
          status: 'aborted', batchId: batch.batchId, stepId: batch.stepId,
          abortReason: String(this.options.signal.reason || 'Tool execution aborted'),
          partialResults: results
        }
      }
      const call = batch.calls[callIndex]
      if (isConcurrentFetch(call)) {
        let end = callIndex + 1
        while (end < batch.calls.length && isConcurrentFetch(batch.calls[end])) end++
        const outcomes = await this.executeFetches(batch.calls.slice(callIndex, end))
        for (const outcome of outcomes) results.push(outcome.result)
        const terminal = outcomes.find(outcome => outcome.terminalOutcome)
        if (terminal?.terminalOutcome) return terminal.terminalOutcome(batch, results)
        callIndex = end - 1
        continue
      }
      if (call.confirmationPolicy.mode === 'required') {
        await this.options.agentEventEmitter?.emitToolAwaitingConfirmation({
          timestamp: this.options.runtimeClock.now(),
          stepId: call.stepId,
          toolCallId: call.toolCallId,
          toolCallIndex: call.index,
          toolName: call.name
        })

        const decision = await this.options.requestConfirmation?.({
          stepId: call.stepId,
          toolCallId: call.toolCallId,
          toolCallIndex: call.index,
          toolName: call.name,
          arguments: call.arguments,
          policy: call.confirmationPolicy
        })

        if (decision?.approved) {
          const approvedCall = {
            ...call,
            arguments: decision.arguments ?? call.arguments
          }
          const result = await this.executeCall(approvedCall)
          results.push(result.result)
          if (result.terminalOutcome) {
            return result.terminalOutcome(batch, results)
          }
          continue
        }

        const rawDeniedResult = toDeniedFact(call)
        const deniedResult: ToolDeniedFact = {
          ...rawDeniedResult,
          modelContent: this.options.toolResultNormalizer?.normalize(rawDeniedResult).modelContent
        }

        await this.options.agentEventEmitter?.emitToolConfirmationDenied({
          timestamp: this.options.runtimeClock.now(),
          deniedResult
        })

        results.push(deniedResult)
        continue
      }

      const result = await this.executeCall(call)
      results.push(result.result)
      if (result.terminalOutcome) {
        return result.terminalOutcome(batch, results)
      }
      if (call.name === 'ask_user_question') {
        results.push(
          ...batch.calls.slice(callIndex + 1).map((deferredCall) => ({
            stepId: deferredCall.stepId,
            toolCallId: deferredCall.toolCallId,
            toolCallIndex: deferredCall.index,
            toolName: deferredCall.name,
            status: 'success' as const,
            content: {
              status: 'deferred_due_to_user_question',
              reason: 'Submit this tool call again after incorporating the user answer.'
            }
          }))
        )
        break
      }
    }

    if (this.options.signal?.aborted) {
      return {
        status: 'aborted', batchId: batch.batchId, stepId: batch.stepId,
        abortReason: String(this.options.signal.reason || 'Tool execution aborted'),
        partialResults: results
      }
    }

    return {
      status: 'completed',
      batchId: batch.batchId,
      stepId: batch.stepId,
      results
    }
  }

  private async executeFetches(calls: ToolBatch['calls']): Promise<CallExecutionOutcome[]> {
    const outcomes: CallExecutionOutcome[] = []
    let next = 0
    let stopped = false
    const worker = async (): Promise<void> => {
      try {
        while (!stopped && !this.options.signal?.aborted && next < calls.length) {
          const index = next++
          const outcome = await this.executeCall(calls[index], () => { stopped = true })
          outcomes[index] = outcome
        }
      } catch (error) {
        stopped = true
        throw error
      }
    }

    const workers = await Promise.allSettled(Array.from({ length: Math.min(3, calls.length) }, worker))
    for (const worker of workers) {
      if (worker.status === 'rejected') throw worker.reason
    }
    return outcomes
  }

  private async executeCall(
    call: ToolBatch['calls'][number],
    stopFetches?: () => void
  ): Promise<CallExecutionOutcome> {
    let progressEvents = Promise.resolve()
    let executionStartedAt: number | undefined
    let terminal: Promise<CallExecutionOutcome> | undefined
    const onProgress = this.createProgressHandler(call, emit => {
      progressEvents = progressEvents.then(emit)
      void progressEvents.catch(() => stopFetches?.())
    }, startedAt => { executionStartedAt = startedAt })
    const settle = (result: ToolExecutionResult): Promise<CallExecutionOutcome> => {
      if (!terminal) {
        if (result.status === 'aborted' && this.options.abortedResultDisposition !== 'non_terminal') {
          stopFetches?.()
        }
        const now = this.options.runtimeClock.now()
        terminal = progressEvents.then(() => this.publishResult(call, result, now, executionStartedAt))
        void terminal.catch(() => stopFetches?.())
      }
      return terminal
    }
    const context: ToolExecutionProgressContext = {
      onProgress: progress => {
        onProgress(progress)
        if (stopFetches && (progress.phase === 'completed' || progress.phase === 'failed')
          && progress.id === call.toolCallId && progress.result?.id === call.toolCallId) {
          void settle(progress.result)
        }
      }
    }
    const props = [toToolCallProps(call)]
    try {
      const results = this.options.executeToolCalls
        ? await this.options.executeToolCalls(props, context)
        : await new ToolExecutor({ signal: this.options.signal, onProgress: context.onProgress }).execute(props)
      const result = results.find(result => result.id === call.toolCallId)
      if (!result) throw new Error(`Missing execution result for tool call ${call.toolCallId}`)
      return await settle(result)
    } catch (error) {
      stopFetches?.()
      await Promise.allSettled([progressEvents, terminal])
      throw error
    }
  }

  private async publishResult(
    call: ToolBatch['calls'][number],
    executionResult: ToolExecutionResult,
    completedAt: number,
    executionStartedAt?: number
  ): Promise<CallExecutionOutcome> {
    const rawResult = toToolResultFact(call, executionResult, completedAt, executionStartedAt)
    const result = this.options.toolResultNormalizer?.normalize(rawResult) ?? rawResult

    if (result.status === 'aborted') {
      await this.options.agentEventEmitter?.emitToolExecutionAborted({
        timestamp: completedAt,
        phase: 'aborted',
        result
      })

      if (this.options.abortedResultDisposition === 'non_terminal') {
        return { result }
      }

      return {
        result,
        terminalOutcome: (batch, results) => ({
          status: 'aborted',
          batchId: batch.batchId,
          stepId: batch.stepId,
          abortReason: result.error?.message || 'Tool execution aborted',
          partialResults: results
        })
      }
    }

    if (result.status === 'success') {
      await this.options.agentEventEmitter?.emitToolExecutionCompleted({
        timestamp: completedAt,
        phase: 'completed',
        result
      })

      return { result }
    }

    const failureResult = result as ToolFailureFact
    await this.options.agentEventEmitter?.emitToolExecutionFailed({
      timestamp: completedAt,
      phase: 'failed',
      result: failureResult
    })

    return { result }
  }

  private createProgressHandler(
    call: ToolBatch['calls'][number],
    enqueueEvent: (emit: () => Promise<void>) => void,
    onExecutionStarted?: (startedAt: number) => void
  ): (progress: ToolExecutionProgress) => void {
    let startedEmitted = false

    return (progress) => {
      if (progress.phase === 'output' && progress.id === call.toolCallId) {
        enqueueEvent(
          () =>
            this.options.agentEventEmitter?.emitToolExecutionOutput({
              timestamp: this.options.runtimeClock.now(),
              stepId: call.stepId,
              toolCallId: call.toolCallId,
              toolCallIndex: call.index,
              toolName: call.name,
              phase: 'output',
              output: progress.output
            }) ?? Promise.resolve()
        )
        return
      }

      if (progress.phase !== 'started' || startedEmitted || progress.id !== call.toolCallId) {
        return
      }

      startedEmitted = true
      const startedAt = this.options.runtimeClock.now()
      onExecutionStarted?.(startedAt)
      enqueueEvent(
        () =>
          this.options.agentEventEmitter?.emitToolExecutionStarted({
            timestamp: startedAt,
            stepId: call.stepId,
            toolCallId: call.toolCallId,
            toolCallIndex: call.index,
            toolName: call.name,
            phase: 'started'
          }) ?? Promise.resolve()
      )
    }
  }
}
