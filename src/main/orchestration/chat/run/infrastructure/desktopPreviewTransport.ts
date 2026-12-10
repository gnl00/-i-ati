import { CHAT_RENDER_EVENTS, type PreviewSegmentAppend } from '@shared/chat/render-events'
import type { RunEvent, RunEventEnvelope } from '@shared/run/events'
import { applyMessageSegmentPatchToEntity } from '@shared/run/messagePatch'

type Snapshot = RunEventEnvelope<typeof CHAT_RENDER_EVENTS.PREVIEW_UPDATED>
type Patch = RunEventEnvelope<typeof CHAT_RENDER_EVENTS.PREVIEW_SEGMENT_UPDATED>
type ActivePreview = {
  snapshot: Snapshot
  pending?: Patch
  timer?: ReturnType<typeof setTimeout>
}

function getAppend(previous: MessageEntity, patch: Patch['payload']['patch']): PreviewSegmentAppend | undefined {
  const next = patch.segment
  const last = previous.body.segments?.at(-1)
  if ((next.type !== 'text' && next.type !== 'reasoning') || last?.type !== next.type ||
      !next.segmentId || next.segmentId !== last.segmentId ||
      next.timestamp !== last.timestamp || patch.replaceSegments || patch.toolCalls ||
      (patch.typewriterCompleted !== undefined && previous.body.typewriterCompleted !== patch.typewriterCompleted) ||
      (next.type === 'reasoning' && last.type === 'reasoning' && (next.endedAt !== last.endedAt || patch.content !== undefined)) ||
      !next.content.startsWith(last.content)) return

  const text = next.content.slice(last.content.length)
  const append: PreviewSegmentAppend = {
    segmentId: next.segmentId, segmentType: next.type, offset: last.content.length, text
  }
  if (next.type === 'text') {
    const content = previous.body.content
    if (typeof content !== 'string' || typeof patch.content !== 'string' ||
        patch.content.length !== content.length + text.length || !patch.content.startsWith(content) || !patch.content.endsWith(text)) return
    append.contentOffset = content.length
  }
  return append
}

/** Each run keeps one delivered snapshot and the latest cumulative patch until the next frame. */
export class DesktopPreviewTransport {
  private readonly previews = new Map<string, ActivePreview>()

  constructor(private readonly send: (event: RunEvent) => void) {}

  deliver(event: RunEvent): void {
    const active = this.previews.get(event.submissionId)
    if (active && event.type === CHAT_RENDER_EVENTS.PREVIEW_SEGMENT_UPDATED) {
      if (active.pending && active.pending.payload.patch.segment.segmentId !== event.payload.patch.segment.segmentId) {
        this.flush(active)
      }
      active.pending = event
      active.timer ??= setTimeout(() => this.flush(active), 16)
      return
    }

    if (active) this.flush(active)
    const assistantCommitted = (event.type === CHAT_RENDER_EVENTS.MESSAGE_CREATED ||
      event.type === CHAT_RENDER_EVENTS.MESSAGE_UPDATED) && event.payload.message.body.role === 'assistant'
    if (event.type === CHAT_RENDER_EVENTS.PREVIEW_UPDATED) {
      this.previews.set(event.submissionId, { snapshot: event })
    } else if (assistantCommitted || event.type === CHAT_RENDER_EVENTS.PREVIEW_CLEARED || event.type === 'run.completed' ||
        event.type === 'run.failed' || event.type === 'run.aborted') {
      this.previews.delete(event.submissionId)
    }
    this.send(event)
  }

  replay(submissionId?: string): void {
    for (const [id, active] of this.previews) {
      if (!submissionId || id === submissionId) this.flush(active, true)
    }
  }

  private flush(active: ActivePreview, replay = false): void {
    if (active.timer) clearTimeout(active.timer)
    active.timer = undefined
    const patch = active.pending
    active.pending = undefined
    if (patch) {
      const previous = active.snapshot.payload.message
      const message = applyMessageSegmentPatchToEntity(previous, patch.payload.patch)
      active.snapshot = { ...patch, type: CHAT_RENDER_EVENTS.PREVIEW_UPDATED, payload: { message } }
      const append = !replay && getAppend(previous, patch.payload.patch)
      if (append) {
        if (append.text) this.send({ ...patch, type: CHAT_RENDER_EVENTS.PREVIEW_SEGMENT_APPENDED, payload: append })
        return
      }
    }
    if (replay || patch) this.send(active.snapshot)
  }
}
