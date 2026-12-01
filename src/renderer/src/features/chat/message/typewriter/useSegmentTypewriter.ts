import { useCallback, useLayoutEffect, useReducer, useRef } from 'react'
import { tokenizeText } from '@renderer/shared/lib/tokenizeText'

interface SegmentTypewriterOptions {
  minSpeed?: number
  maxSpeed?: number
  enabled?: boolean
  isStreaming?: boolean
  onTyping?: () => void
  onSegmentStart?: (segmentIndex: number) => void
  onSegmentComplete?: (segmentIndex: number) => void
  onAllComplete?: () => void
  granularity?: 'character' | 'token'
  batchUpdateInterval?: number
}

export interface SegmentTypewriterRenderState {
  shouldRender: boolean
  visibleLength: number
  visibleText?: string
  isTyping: boolean
}

export interface UseSegmentTypewriterResult {
  activeSegmentIndex: number
  currentSegmentOffset: number
  getSegmentState: (segmentId: string) => SegmentTypewriterRenderState
  isAllComplete: boolean
  forceComplete: () => void
}

interface PlaybackSegment {
  content: string
  ends: number[]
  visible: number
  published: number
  completed: boolean
}

/** Record UTF-16 offsets so each publication can slice the source directly. */
function updateSegment(
  previous: PlaybackSegment | undefined,
  content: string,
  granularity: SegmentTypewriterOptions['granularity']
): PlaybackSegment {
  if (previous?.content === content) return previous
  const entry = previous && content.startsWith(previous.content)
    ? previous
    : { content: '', ends: [], visible: 0, published: 0, completed: false }
  let offset = entry.content.length
  const addition = content.slice(offset)
  const tokens = granularity === 'character' ? Array.from(addition) : tokenizeText(addition)
  for (const token of tokens) {
    offset += token.length
    entry.ends.push(offset)
  }
  entry.content = content
  entry.completed = false
  return entry
}

export function useSegmentTypewriter(
  segments: TextSegment[],
  options: SegmentTypewriterOptions = {}
): UseSegmentTypewriterResult {
  const { enabled = true, isStreaming = false, granularity = 'token' } = options
  const entries = useRef(new Map<string, PlaybackSegment>())
  const input = useRef({ segments, options })
  const active = useRef<string | null>(null)
  const complete = useRef(false)
  const frame = useRef<number | null>(null)
  const lastTick = useRef(-Infinity)
  const lastPublish = useRef(-Infinity)
  const [, publish] = useReducer((version: number) => version + 1, 0)

  const cancel = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
  }, [])

  const forceComplete = useCallback(() => {
    if (complete.current) return
    cancel()
    complete.current = true
    active.current = null
    publish()
    input.current.options.onAllComplete?.()
  }, [cancel])

  const tick = useCallback(function advance(timestamp: number): void {
    frame.current = null
    const { segments: ordered, options: current } = input.current
    const index = ordered.findIndex(({ segmentId }) => {
      const entry = entries.current.get(segmentId)
      return entry && entry.visible < entry.ends.length
    })
    if (index === -1) {
      if (!current.isStreaming) forceComplete()
      return
    }

    const id = ordered[index].segmentId
    const entry = entries.current.get(id)!
    const backlog = entry.ends.length - entry.visible
    const cadence = backlog > 8 ? current.minSpeed ?? 30 : current.maxSpeed ?? 80
    if (timestamp - lastTick.current >= cadence) {
      if (active.current !== id) {
        active.current = id
        current.onSegmentStart?.(index)
      }
      // Drain large bursts over several frames without slowing down short, paced input.
      const count = Math.max(1, Math.ceil(backlog / 6))
      entry.visible = Math.min(entry.ends.length, entry.visible + count)
      lastTick.current = timestamp
      const caughtUp = entry.visible === entry.ends.length
      if (caughtUp || timestamp - lastPublish.current >= (current.batchUpdateInterval ?? 50)) {
        lastPublish.current = timestamp
        entry.published = entry.visible
        publish()
        current.onTyping?.()
      }
      if (caughtUp) {
        if (index < ordered.length - 1 || !current.isStreaming) {
          entry.completed = true
          current.onSegmentComplete?.(index)
        }
        if (index === ordered.length - 1) {
          if (!current.isStreaming) forceComplete()
          return
        }
      }
    }
    frame.current = requestAnimationFrame(advance)
  }, [forceComplete])

  useLayoutEffect(() => {
    input.current = { segments, options }
  })

  useLayoutEffect(() => {
    if (!enabled) {
      cancel()
      return
    }
    if (complete.current) return
    const next = new Map<string, PlaybackSegment>()
    for (const [index, segment] of segments.entries()) {
      const entry = updateSegment(entries.current.get(segment.segmentId), segment.content, granularity)
      if (entry.visible > 0 && entry.visible === entry.ends.length && !entry.completed
        && (index !== segments.length - 1 || !isStreaming)) {
        entry.completed = true
        input.current.options.onSegmentComplete?.(index)
      }
      next.set(segment.segmentId, entry)
    }
    entries.current = next
    if (frame.current === null && (!isStreaming || [...next.values()].some(e => e.visible < e.ends.length))) {
      frame.current = requestAnimationFrame(tick)
    }
  }, [segments, enabled, isStreaming, granularity, cancel, tick])

  useLayoutEffect(() => cancel, [cancel])

  const getSegmentState = (segmentId: string): SegmentTypewriterRenderState => {
    const segment = segments.find(item => item.segmentId === segmentId)
    if (!segment) return { shouldRender: false, visibleLength: 0, isTyping: false }
    const entry = entries.current.get(segmentId)
    if (!enabled || complete.current || (entry?.completed && entry.content === segment.content)) {
      return { shouldRender: true, visibleLength: Infinity, visibleText: segment.content, isTyping: false }
    }
    const visible = entry && segment.content.startsWith(entry.content) ? entry.published : 0
    const length = visible && entry ? entry.ends[visible - 1] : 0
    return {
      shouldRender: length > 0 || !segment.content,
      visibleLength: visible,
      visibleText: segment.content.slice(0, length),
      isTyping: true
    }
  }

  return {
    activeSegmentIndex: segments.findIndex(segment => segment.segmentId === active.current),
    currentSegmentOffset: active.current ? entries.current.get(active.current)?.published ?? 0 : 0,
    getSegmentState,
    isAllComplete: complete.current,
    forceComplete
  }
}
