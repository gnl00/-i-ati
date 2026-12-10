import { RUN_STATES } from '@shared/run/lifecycle-events'
import type { AgentEvent } from '@main/agent/contracts/HostRuntimeContracts'
import { AgentRenderStateReducer } from './AgentRenderStateReducer'
import type { AgentRenderState } from './AgentRenderState'
import type { HostRenderEvent } from './HostRenderEvent'

export class HostRenderEventMapper {
  private readonly reducer = new AgentRenderStateReducer()

  /**
   * 直接暴露唯一 fold 点的只读快照，供 host 查询最终 usage/render state。
   */
  snapshot(): AgentRenderState {
    return this.reducer.snapshot()
  }

  map(event: AgentEvent): HostRenderEvent[] {
    if (event.type === 'step.delta' && (
      event.delta.type === 'response_metadata' || event.delta.type === 'finish_reason'
    )) return []
    const next = this.reducer.apply(event)
    return this.buildHostEvents(event, next)
  }

  private buildHostEvents(
    event: AgentEvent,
    next: ReturnType<AgentRenderStateReducer['snapshot']>
  ): HostRenderEvent[] {
    const hostEvents: HostRenderEvent[] = []

    // P2：usage 是否变化由 reducer 在 fold 时判定（usage_delta 或 step 收口都可能改），
    // 不再靠 mapper 自己 snapshot previous 做 lastUsage !== 比较。
    if (this.reducer.lastUsageChanged && next.lastUsage) {
      hostEvents.push({
        type: 'host.usage.updated',
        timestamp: this.resolveTimestamp(event),
        usage: next.lastUsage
      })
    }

    switch (event.type) {
      case 'step.started':
        hostEvents.push({
          type: 'host.lifecycle.updated',
          timestamp: event.timestamp,
          state: RUN_STATES.STREAMING
        })
        return hostEvents

      case 'step.delta':
        if (event.delta.type === 'tool_call_ready') {
          hostEvents.push({
            type: 'host.tool.detected',
            timestamp: event.timestamp,
            stepId: event.stepId,
            toolCallId: event.delta.toolCall.id,
            toolCallIndex: event.delta.toolCall.index ?? 0,
            toolName: event.delta.toolCall.function.name,
            toolArgs: event.delta.toolCall.function.arguments
          })
        }
        if (next.preview && event.delta.type !== 'usage_delta') {
          hostEvents.push({
            type: 'host.preview.updated',
            timestamp: event.timestamp,
            preview: next.preview,
            previewEffect: this.reducer.lastPreviewEffect
          })
        }
        return hostEvents

      case 'step.completed':
      case 'step.failed':
      case 'step.aborted':
        hostEvents.push({
          type: 'host.preview.cleared',
          timestamp: event.timestamp,
          replacedByCommit: true
        })
        hostEvents.push({
          type: 'host.committed.updated',
          timestamp: event.timestamp,
          committed: next.committed,
          previewWasActive: this.reducer.lastPreviewWasActive
        })
        return hostEvents

      case 'tool.awaiting_confirmation':
        hostEvents.push({
          type: 'host.tool.confirmation.required',
          timestamp: event.timestamp,
          stepId: event.stepId,
          toolCallId: event.toolCallId,
          toolCallIndex: event.toolCallIndex,
          toolName: event.toolName
        })
        return hostEvents

      case 'tool.confirmation_denied':
        hostEvents.push({
          type: 'host.committed.updated',
          timestamp: event.timestamp,
          committed: next.committed,
          previewWasActive: false
        })
        hostEvents.push({
          type: 'host.tool.result.available',
          timestamp: event.timestamp,
          result: event.deniedResult
        })
        return hostEvents

      case 'tool.execution_progress':
        if (event.phase === 'started') {
          hostEvents.push({
            type: 'host.committed.updated',
            timestamp: event.timestamp,
            committed: next.committed,
            previewWasActive: false
          })
          hostEvents.push({
            type: 'host.lifecycle.updated',
            timestamp: event.timestamp,
            state: RUN_STATES.EXECUTING_TOOLS
          })
          hostEvents.push({
            type: 'host.tool.execution.started',
            timestamp: event.timestamp,
            stepId: event.stepId,
            toolCallId: event.toolCallId,
            toolCallIndex: event.toolCallIndex,
            toolName: event.toolName
          })
          return hostEvents
        }
        if (event.phase === 'output') {
          hostEvents.push({
            type: 'host.tool.execution.output',
            timestamp: event.timestamp,
            stepId: event.stepId,
            toolCallId: event.toolCallId,
            toolCallIndex: event.toolCallIndex,
            toolName: event.toolName,
            output: event.output
          })
          return hostEvents
        }

        hostEvents.push({
          type: 'host.committed.updated',
          timestamp: event.timestamp,
          committed: next.committed,
          previewWasActive: false
        })
        hostEvents.push({
          type: 'host.tool.result.available',
          timestamp: event.timestamp,
          result: event.result
        })
        return hostEvents

      case 'steering.consumed':
        hostEvents.push({
          type: 'host.steering.consumed',
          timestamp: event.timestamp,
          message: event.message
        })
        return hostEvents

      case 'loop.completed':
        hostEvents.push({
          type: 'host.committed.updated',
          timestamp: event.timestamp,
          committed: next.committed,
          previewWasActive: false
        })
        hostEvents.push({
          type: 'host.preview.cleared',
          timestamp: event.timestamp
        })
        hostEvents.push({
          type: 'host.lifecycle.updated',
          timestamp: event.timestamp,
          state: RUN_STATES.COMPLETED
        })
        return hostEvents

      case 'loop.failed':
        hostEvents.push({
          type: 'host.committed.updated',
          timestamp: event.timestamp,
          committed: next.committed,
          previewWasActive: false
        })
        hostEvents.push({
          type: 'host.preview.cleared',
          timestamp: event.timestamp
        })
        hostEvents.push({
          type: 'host.lifecycle.updated',
          timestamp: event.timestamp,
          state: RUN_STATES.FAILED
        })
        return hostEvents

      case 'loop.aborted':
        hostEvents.push({
          type: 'host.committed.updated',
          timestamp: event.timestamp,
          committed: next.committed,
          previewWasActive: false
        })
        hostEvents.push({
          type: 'host.preview.cleared',
          timestamp: event.timestamp
        })
        hostEvents.push({
          type: 'host.lifecycle.updated',
          timestamp: event.timestamp,
          state: RUN_STATES.ABORTED
        })
        return hostEvents
    }
  }

  private resolveTimestamp(event: AgentEvent): number {
    return 'timestamp' in event ? event.timestamp : Date.now()
  }
}
