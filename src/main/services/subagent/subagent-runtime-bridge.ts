import type { RunEventEmitter, ToolConfirmationDecision, ToolConfirmationRequest, ToolConfirmationRequester } from '@main/agent/contracts'
import type { AgentRuntimeNotification } from '@main/agent/contracts/HostRuntimeContracts'
import { MESSAGE_SOURCE } from '@shared/messages/messageSources'
import { SUBAGENT_EVENTS } from '@shared/subagent/events'
import type { SubagentRecord } from '@tools/subagent/index.d'
import type { AgentRequestSpec } from '@main/agent/contracts/HostRuntimeContracts'

const TERMINAL_SUBAGENT_STATUSES = new Set<SubagentRecord['status']>([
  'completed',
  'failed',
  'cancelled',
  'interrupted'
])
const MAX_NOTIFICATION_SUMMARY_CHARS = 600

const formatSubagentCompletionNotification = (subagent: SubagentRecord): string => {
  const lines = [
    '<subagent_notification>',
    `Subagent ${subagent.status}: subagent_id=${subagent.id}${subagent.run_id ? `, run_id=${subagent.run_id}` : ''}, role=${subagent.role}.`
  ]
  if (subagent.summary?.trim()) {
    const summary = subagent.summary.trim()
    const clipped = summary.length > MAX_NOTIFICATION_SUMMARY_CHARS
      ? `${summary.slice(0, MAX_NOTIFICATION_SUMMARY_CHARS)}...`
      : summary
    lines.push(`Summary: ${clipped}`)
  }
  if (subagent.error?.trim()) {
    lines.push(`Error: ${subagent.error.trim()}`)
  }
  if (subagent.artifacts?.files_touched?.length) {
    lines.push(`Files touched: ${subagent.artifacts.files_touched.join(', ')}`)
  }
  lines.push(
    `Use \`subagent\` with action="inspect" and subagent_id="${subagent.id}"${subagent.run_id ? ` (run_id="${subagent.run_id}")` : ''} to read the full transcript and detailed evidence.`,
    '</subagent_notification>'
  )
  return lines.join('\n')
}

type ParentRuntimeChannel = {
  requester: ToolConfirmationRequester
  emitter: RunEventEmitter
  cancelConfirmation: (subagentId: string) => void
  requestSpec?: AgentRequestSpec
  modelRef?: ModelRef
}

type RegisteredParentChannel = ParentRuntimeChannel & {
  parentActive: boolean
  children: number
  notifications: AgentRuntimeNotification[]
  notifiedKeys: Set<string>
}

class SubagentRuntimeBridge {
  private readonly channels = new Map<string, RegisteredParentChannel>()

  register(parentSubmissionId: string, channel: ParentRuntimeChannel): void {
    if (this.channels.has(parentSubmissionId)) throw new Error('Subagent parent channel already registered.')
    this.channels.set(parentSubmissionId, {
      ...channel,
      parentActive: true,
      children: 0,
      notifications: [],
      notifiedKeys: new Set()
    })
  }

  retain(parentSubmissionId?: string): () => void {
    const channel = parentSubmissionId ? this.channels.get(parentSubmissionId) : undefined
    if (!channel) return () => {}
    channel.children += 1
    let released = false
    return () => {
      if (released) return
      released = true
      channel.children -= 1
      if (!channel.parentActive && channel.children === 0) this.channels.delete(parentSubmissionId!)
    }
  }

  releaseParent(parentSubmissionId: string): void {
    const channel = this.channels.get(parentSubmissionId)
    if (!channel) return
    channel.parentActive = false
    channel.notifications.length = 0
    if (channel.children === 0) this.channels.delete(parentSubmissionId)
  }

  setRequestSpec(
    parentSubmissionId: string,
    modelRef: ModelRef,
    requestSpec: AgentRequestSpec
  ): void {
    const channel = this.channels.get(parentSubmissionId)
    if (channel) {
      channel.modelRef = modelRef
      channel.requestSpec = requestSpec
    }
  }

  getRequestSpec(parentSubmissionId: string | undefined, modelRef: ModelRef): AgentRequestSpec | undefined {
    const channel = parentSubmissionId ? this.channels.get(parentSubmissionId) : undefined
    return channel?.modelRef?.accountId === modelRef.accountId && channel.modelRef.modelId === modelRef.modelId
      ? channel.requestSpec
      : undefined
  }

  async request(parentSubmissionId: string, request: ToolConfirmationRequest, signal?: AbortSignal): Promise<ToolConfirmationDecision> {
    signal?.throwIfAborted()
    const channel = this.channels.get(parentSubmissionId)
    if (!channel) return { approved: false, reason: 'parent confirmation channel unavailable' }
    const onAbort = (): void => {
      if (request.agent?.subagentId) channel.cancelConfirmation(request.agent.subagentId)
    }
    try {
      const pending = channel.requester.request(request)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
      return await pending
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  emitSubagentUpdated(parentSubmissionId: string, subagent: SubagentRecord): void {
    const channel = this.channels.get(parentSubmissionId)
    if (!channel) return
    channel.emitter.emit(SUBAGENT_EVENTS.SUBAGENT_UPDATED, { subagent })
    if (!channel.parentActive || !TERMINAL_SUBAGENT_STATUSES.has(subagent.status)) return
    const key = `${subagent.id}:${subagent.run_id ?? subagent.revision ?? 0}:${subagent.status}`
    if (channel.notifiedKeys.has(key)) return
    channel.notifiedKeys.add(key)
    channel.notifications.push({
      id: key,
      source: MESSAGE_SOURCE.SUBAGENT_NOTIFICATION,
      content: [{ type: 'input_text', text: formatSubagentCompletionNotification(subagent) }]
    })
  }

  drainNotifications(parentSubmissionId: string): AgentRuntimeNotification[] {
    const channel = this.channels.get(parentSubmissionId)
    if (!channel || channel.notifications.length === 0) return []
    return channel.notifications.splice(0, channel.notifications.length)
  }
}

export const subagentRuntimeBridge = new SubagentRuntimeBridge()
