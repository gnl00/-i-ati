// @vitest-environment happy-dom

import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useSegmentTypewriter,
  type SegmentTypewriterRenderState
} from '../useSegmentTypewriter'

const textSegment = (segmentId: string, content: string): TextSegment => ({
  type: 'text',
  segmentId,
  content,
  timestamp: 1
})

describe('useSegmentTypewriter', () => {
  let container: HTMLDivElement
  let root: Root
  let latestState: SegmentTypewriterRenderState | undefined

  beforeEach(() => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    latestState = undefined
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
  })

  it('catches up during bursts, sleeps while current, and restarts for corrections and new segments', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let nextId = 0
    let now = 0
    const complete = vi.fn()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(++nextId, cb)
      return nextId
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const step = async (): Promise<void> => {
      now += 1000 / 60
      const pending = [...frames.values()]
      frames.clear()
      await act(async () => { pending.forEach(cb => cb(now)) })
    }
    function Probe({ segments, streaming }: { segments: TextSegment[]; streaming: boolean }): ReactElement {
      const playback = useSegmentTypewriter(segments, {
        enabled: true, isStreaming: streaming, onAllComplete: complete,
        minSpeed: 15, maxSpeed: 30, batchUpdateInterval: 32
      })
      return <>{segments.map(segment => playback.getSegmentState(segment.segmentId).visibleText)}</>
    }
    const update = async (first: string, second = '', streaming = true): Promise<void> => {
      const segments = [textSegment('one', first)]
      if (second) segments.push(textSegment('two', second))
      await act(async () => root.render(<Probe segments={segments} streaming={streaming} />))
    }

    for (let index = 1; index <= 120; index++) {
      await update('字'.repeat(index * 5))
      await step()
    }
    expect(container.textContent!.length).toBeGreaterThan(550)
    for (let index = 0; index < 40; index++) await step()
    expect(container.textContent).toBe('字'.repeat(600))
    expect(frames.size).toBe(0)
    expect(complete).not.toHaveBeenCalled()

    await update('新的🙂', '第二段')
    for (let index = 0; index < 20; index++) await step()
    expect(container.textContent).toBe('新的🙂第二段')
    expect(frames.size).toBe(0)
    await update('新的🙂', '第二段', false)
    await step()
    expect(complete).toHaveBeenCalledTimes(1)
    expect(frames.size).toBe(0)
  })

  it('renders newly added segments immediately when playback is disabled', async () => {
    const segment = textSegment('text-1', 'hello world')

    function Probe({ segments }: { segments: TextSegment[] }): null {
      const typewriter = useSegmentTypewriter(segments, {
        enabled: false
      })
      latestState = typewriter.getSegmentState(segment.segmentId)
      return null
    }

    await act(async () => {
      root.render(<Probe segments={[]} />)
    })

    expect(latestState?.shouldRender).toBe(false)

    await act(async () => {
      root.render(<Probe segments={[segment]} />)
    })

    expect(latestState?.shouldRender).toBe(true)
    expect(latestState?.visibleLength).toBe(Infinity)
    expect(latestState?.visibleText).toBe('hello world')
    expect(latestState?.isTyping).toBe(false)
  })
})
