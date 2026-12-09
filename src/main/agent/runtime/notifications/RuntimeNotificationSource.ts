import type { AgentContentPart } from '../context/ContextContentPart'

export interface AgentRuntimeNotification {
  id: string
  source: string
  content: AgentContentPart[]
}

export interface RuntimeNotificationSource {
  drain(): AgentRuntimeNotification[]
}
