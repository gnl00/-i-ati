// @vitest-environment happy-dom

import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReasoningSegment } from '../segments/ReasoningSegment'

const motionTestState = vi.hoisted(() => ({ reducedMotion: false }))

vi.mock('framer-motion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('framer-motion')>()
  return {
    ...actual,
    useReducedMotion: (): boolean => motionTestState.reducedMotion
  }
})

vi.mock('@renderer/features/chat/message/typewriter/StreamingMarkdownLite', () => ({
  StreamingMarkdownLite: ({
    text,
    className,
    animate
  }: {
    text: string
    className?: string
    animate?: boolean
  }): ReactElement => (
    <div
      data-testid="reasoning-streaming-markdown"
      data-mode="lite"
      data-animate={String(animate)}
      className={className}
    >
      {animate ? <span data-testid="fluid-typewriter-tail" /> : null}
      {text}
    </div>
  )
}))

const BASE_TIME = new Date('2026-06-26T00:00:00.000Z')
const createSegment = (overrides: Partial<ReasoningSegment> = {}): ReasoningSegment => ({
  type: 'reasoning',
  segmentId: 'reasoning-1',
  content: 'Inspect current code\n\n- preserve details',
  timestamp: BASE_TIME.getTime(),
  ...overrides
})

describe('ReasoningSegment', () => {
  let container: HTMLDivElement
  let root: Root
  let animationFrames: Map<number, FrameRequestCallback>
  let nextAnimationFrameId: number

  const runNextFrame = async (timestamp: number): Promise<void> => {
    const nextFrame = animationFrames.entries().next().value as [number, FrameRequestCallback] | undefined
    expect(nextFrame).toBeDefined()
    const [id, callback] = nextFrame as [number, FrameRequestCallback]
    animationFrames.delete(id)
    await act(async () => {
      callback(timestamp)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    animationFrames = new Map()
    nextAnimationFrameId = 0
    motionTestState.reducedMotion = false
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      const id = ++nextAnimationFrameId
      animationFrames.set(id, callback)
      return id
    }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
      animationFrames.delete(id)
    }))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('renders a quiet collapsed Thought disclosure for history', async () => {
    await act(async () => root.render(<ReasoningSegment segment={createSegment()} />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Thought"]')
    const panel = container.querySelector('[data-testid="reasoning-inline-panel"]')
    const segment = container.querySelector('[data-testid="reasoning-segment"]')
    const icon = container.querySelector('[data-testid="reasoning-icon"]')
    const label = container.querySelector('[data-testid="reasoning-label"]')
    const description = container.querySelector('[data-testid="reasoning-description"]')
    const chevron = container.querySelector('[data-testid="reasoning-chevron"]')

    expect(trigger?.textContent).toContain('Thought')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    expect(panel?.getAttribute('data-state')).toBe('collapsed')
    expect(panel?.hasAttribute('inert')).toBe(true)
    expect(segment?.classList.contains('my-1.5')).toBe(true)
    expect(segment?.classList.contains('w-full')).toBe(true)
    expect(segment?.classList.contains('max-w-full')).toBe(true)
    expect(trigger?.classList.contains('w-full')).toBe(true)
    expect(trigger?.classList.contains('px-2')).toBe(true)
    expect(panel?.firstElementChild?.firstElementChild?.classList.contains('px-2')).toBe(true)
    expect(trigger?.className).not.toMatch(/(?:^|\s)(?:border|bg-)/)
    expect(trigger?.className).not.toContain('hover:border')
    expect(trigger?.className).not.toContain('hover:bg-')
    expect(icon).toBeNull()
    expect(label?.classList.contains('font-semibold')).toBe(true)
    expect(label?.classList.contains('uppercase')).toBe(false)
    expect(description).toBeNull()
    expect(container.querySelector('[data-testid="reasoning-duration"]')).toBeNull()
    expect(chevron?.classList.contains('ml-auto')).toBe(true)
    const hairline = container.querySelector('[data-testid="reasoning-hairline"]')
    expect(hairline?.classList.contains('w-full')).toBe(true)
    expect(hairline?.classList.contains('border-b')).toBe(true)
    const content = container.querySelector('[data-testid="reasoning-think-content"]')
    expect(content?.classList.contains('border-l')).toBe(true)
    expect(content?.classList.contains('pl-3')).toBe(true)
    const chevronIcon = chevron?.querySelector('svg')
    expect(chevronIcon?.classList.contains('h-3.5')).toBe(true)
    expect(chevronIcon?.classList.contains('w-3.5')).toBe(true)
    expect(chevronIcon?.classList.contains('transition-transform')).toBe(true)
    expect(chevronIcon?.classList.contains('opacity-[0.45]')).toBe(false)
    expect(chevronIcon?.classList.contains('motion-reduce:transition-none')).toBe(true)
    expect(container.querySelector('button[aria-label="Copy think"]')).toBeNull()

    await act(async () => trigger?.click())
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    expect(panel?.getAttribute('data-state')).toBe('expanded')
    expect(panel?.hasAttribute('inert')).toBe(false)
    expect(trigger?.className).not.toMatch(/(?:^|\s)(?:border|bg-)/)
    expect(container.textContent).toContain('preserve details')
  })

  it('opens while streaming and forces the disclosure closed when streaming settles', async () => {
    const segment = createSegment({ timestamp: Date.now() })
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Thinking"]')
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    expect(trigger?.getAttribute('aria-label')).toBe('Toggle Thinking')
    expect(container.querySelector('[data-testid="reasoning-label"]')?.textContent).toBe('Thinking')

    await act(async () => trigger?.click())
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => trigger?.click())
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming={false} />))
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    expect(trigger?.getAttribute('aria-label')).toBe('Toggle Thought')
    expect(container.querySelector('[data-testid="reasoning-label"]')?.textContent).toBe('Thought')

    await act(async () => trigger?.click())
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => root.render(<ReasoningSegment segment={{ ...segment, content: 'Updated' }} />))
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
  })

  it('forces a manually collapsed streaming disclosure closed when streaming settles', async () => {
    const segment = createSegment({ timestamp: Date.now() })
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Thinking"]')

    await act(async () => trigger?.click())
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming={false} />))
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
  })

  it('synchronizes a completed disclosure when streaming starts', async () => {
    const segment = createSegment()
    await act(async () => root.render(<ReasoningSegment segment={segment} />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Thought"]')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))
    expect(trigger?.getAttribute('aria-label')).toBe('Toggle Thinking')
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
  })

  it('uses quiet lite Markdown for partial streaming content and full Markdown after completion', async () => {
    const segment = createSegment({ content: '甲乙丙' })
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))

    await runNextFrame(0)
    const streamingRenderer = container.querySelector('[data-testid="reasoning-streaming-markdown"]')
    expect(streamingRenderer?.getAttribute('data-mode')).toBe('lite')
    expect(streamingRenderer?.getAttribute('data-animate')).toBe('false')
    expect(streamingRenderer?.querySelector('[data-testid="fluid-typewriter-tail"]')).toBeNull()
    expect(streamingRenderer?.textContent).toBe('甲')

    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming={false} />))
    expect(container.querySelector('[data-testid="reasoning-streaming-markdown"]')).toBeNull()
    expect(container.querySelector('[data-testid="reasoning-think-content"]')?.textContent).toContain('甲乙丙')
  })

  it('synchronizes a collapsed Think and plays only later appended content after reopen', async () => {
    const segment = createSegment({ content: '甲乙' })
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))
    await runNextFrame(0)
    expect(container.querySelector('[data-testid="reasoning-streaming-markdown"]')?.textContent).toBe('甲')

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Thinking"]')
    await act(async () => trigger?.click())
    const synchronizedSegment = { ...segment, content: '甲乙丙' }
    await act(async () => root.render(<ReasoningSegment segment={synchronizedSegment} isStreaming />))
    expect(container.querySelector('[data-testid="reasoning-streaming-markdown"]')?.textContent).toBe('甲乙丙')

    await act(async () => trigger?.click())
    const appendedSegment = { ...synchronizedSegment, content: '甲乙丙丁戊己' }
    await act(async () => root.render(<ReasoningSegment segment={appendedSegment} isStreaming />))
    await runNextFrame(0)
    await runNextFrame(32)
    expect(container.querySelector('[data-testid="reasoning-streaming-markdown"]')?.textContent).toBe('甲乙丙丁戊')
  })

  it('uses full Markdown and immediate content for reduced motion', async () => {
    motionTestState.reducedMotion = true
    const segment = createSegment({ content: '甲乙丙' })

    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))
    expect(container.querySelector('[data-testid="reasoning-streaming-markdown"]')).toBeNull()
    expect(container.querySelector('[data-testid="reasoning-think-content"]')?.textContent).toContain('甲乙丙')
    expect(animationFrames).toHaveLength(0)
  })

  it('updates duration while streaming', async () => {
    const segment = createSegment({ timestamp: Date.now(), content: 'Original\n```ts\nconst x = 1' })
    await act(async () => root.render(<ReasoningSegment segment={segment} isStreaming />))
    expect(container.querySelector('[data-testid="reasoning-duration"]')?.textContent).toBe('1s')
    await act(async () => vi.advanceTimersByTime(1250))
    expect(container.querySelector('[data-testid="reasoning-duration"]')?.textContent).toBe('2s')
  })

  it('places the duration immediately before the disclosure chevron', async () => {
    const segment = createSegment({ endedAt: BASE_TIME.getTime() + 1250 })
    await act(async () => root.render(<ReasoningSegment segment={segment} />))

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Thought"]')
    const childTestIds = Array.from(trigger?.children ?? []).map(
      child => child.getAttribute('data-testid')
    )

    expect(childTestIds).toEqual([
      'reasoning-label',
      'reasoning-duration',
      'reasoning-chevron'
    ])
    expect(trigger?.querySelector('[data-testid="reasoning-label"]')?.textContent).toBe('Thought')
    expect(trigger?.querySelector('[data-testid="reasoning-duration"]')?.textContent).toBe('2s')
    expect(trigger?.querySelector('[data-testid="reasoning-duration"]')?.classList.contains('ml-auto'))
      .toBe(true)
    expect(trigger?.querySelector('[data-testid="reasoning-duration"]')
      ?.classList.contains('opacity-[0.45]')).toBe(false)
    expect(trigger?.querySelector('[data-testid="reasoning-chevron"]')?.classList.contains('ml-auto'))
      .toBe(false)
  })

  it('expands reasoning by clicking the first sentence and restores the preview on collapse', async () => {
    const content = 'Inspect the current code. Then verify the implementation.'
    await act(async () => root.render(<ReasoningSegment segment={createSegment({ content })} nestedDisclosure />))
    expect(container.querySelector('[data-testid="reasoning-label"]')).toBeNull()
    expect(container.querySelector('[data-testid="reasoning-think-content"]')).toBeNull()
    const preview = container.querySelector<HTMLButtonElement>('button[aria-label="Expand thinking"]')!
    expect(preview.textContent).toBe('Inspect the current code.…')
    expect(preview.getAttribute('aria-expanded')).toBe('false')
    expect(preview.firstElementChild?.tagName.toLowerCase()).toBe('svg')
    expect(preview.querySelector('svg')?.classList.contains('rotate-90')).toBe(false)
    await act(async () => preview.click())
    const panel = container.querySelector('[data-testid="reasoning-think-content"]')!
    expect(panel.textContent).toBe(content)
    expect(panel.firstElementChild!.classList.contains('overflow-y-auto')).toBe(true)
    const collapse = container.querySelector<HTMLButtonElement>('button[aria-label="Collapse thinking"]')!
    expect(collapse).toBe(preview)
    expect(collapse.textContent).toBe('Hide')
    expect(collapse.classList.contains('w-full')).toBe(true)
    expect(collapse.contains(panel)).toBe(false)
    expect(collapse.nextElementSibling).toBe(panel.parentElement)
    expect(container.textContent).toBe('Hide' + content)
    const guide = container.querySelector('[data-testid="reasoning-guide"]')!
    expect(guide.classList.contains('border-l')).toBe(true)
    expect(guide.getAttribute('aria-hidden')).toBe('true')
    expect(panel.classList.contains('pl-3')).toBe(false)
    expect(collapse.querySelector('svg')?.classList.contains('rotate-90')).toBe(true)
    expect(collapse.getAttribute('aria-controls')).toBe(panel.parentElement!.id)
    expect(collapse.getAttribute('aria-expanded')).toBe('true')
    await act(async () => collapse.click())
    expect(container.querySelector('[data-testid="reasoning-guide"]')).toBeNull()
    expect(container.querySelector('[data-testid="reasoning-think-content"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Expand thinking"]')!.textContent).toBe('Inspect the current code.…')
  })

  it('renders complete Markdown once below the collapse handler without collapsing on content clicks', async () => {
    const content = 'Check **current code**. Then inspect the result.\n\n- Preserve the list\n- Keep `inline code`'
    await act(async () => root.render(<ReasoningSegment segment={createSegment({ content })} nestedDisclosure />))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand thinking"]')!.click())
    expect(container.querySelectorAll('strong')).toHaveLength(1)
    expect(container.querySelector('strong')!.textContent).toBe('current code')
    expect(container.querySelectorAll('li')).toHaveLength(2)
    expect(container.querySelector('code')!.textContent).toBe('inline code')
    expect(container.textContent!.match(/Check/g)).toHaveLength(1)
    await act(async () => container.querySelector<HTMLElement>('strong')!.click())
    expect(container.querySelector('button[aria-label="Collapse thinking"]')?.getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the focused trigger while toggling and shows content immediately with reduced motion', async () => {
    motionTestState.reducedMotion = true
    await act(async () => root.render(<ReasoningSegment segment={createSegment()} nestedDisclosure />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Expand thinking"]')!
    trigger.focus()
    await act(async () => trigger.click())
    expect(document.activeElement).toBe(trigger)
    expect(trigger.textContent).toBe('Hide')
    expect((container.querySelector('[data-testid="reasoning-think-content"]')!.parentElement as HTMLElement).style.opacity).toBe('1')
    await act(async () => trigger.click())
    expect(document.activeElement).toBe(trigger)
    expect(container.querySelector('[data-testid="reasoning-think-content"]')).toBeNull()
  })

  it('appends each live update immediately and replaces the compact preview with the summary on handoff', async () => {
    const initial = createSegment({ content: 'Inspect the workspace.' })
    await act(async () => root.render(<ReasoningSegment segment={{ ...initial, content: '' }} nestedDisclosure isStreaming />))
    const trigger = container.querySelector('button')!
    const livePreview = container.querySelector('[data-testid="reasoning-live-preview"]')!
    expect(trigger.textContent).toBe('Thinking…')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(livePreview.children[0].children).toHaveLength(0)
    await act(async () => root.render(<ReasoningSegment segment={initial} nestedDisclosure isStreaming />))
    const firstChunk = livePreview.querySelector('.reasoning-live-chunk')
    expect(firstChunk?.textContent).toBe(initial.content)

    const appended = { ...initial, content: initial.content + ' 再检查工具输出。' }
    await act(async () => root.render(<ReasoningSegment segment={appended} nestedDisclosure isStreaming />))
    const chunks = livePreview.querySelectorAll('.reasoning-live-chunk')
    expect(chunks[0]).toBe(firstChunk)
    expect(chunks[1].textContent).toBe(' 再检查工具输出。')
    expect(livePreview.textContent).toBe(appended.content)
    expect(animationFrames.size).toBe(0)

    await act(async () => root.render(<ReasoningSegment segment={appended} nestedDisclosure />))
    expect(livePreview.isConnected).toBe(false)
    expect(trigger.textContent).toBe('Inspect the workspace.…')
    expect(container.querySelector('[data-testid="reasoning-think-content"]')).toBeNull()
  })

  it('does not replay a corrected live snapshot or split a UTF-16 surrogate pair between chunks', async () => {
    const segment = createSegment({ content: 'Work \uD83D' })
    await act(async () => root.render(<ReasoningSegment segment={segment} nestedDisclosure isStreaming />))
    const preview = container.querySelector('[data-testid="reasoning-live-preview"]')!
    expect(preview.textContent).toBe('Work ')
    await act(async () => root.render(<ReasoningSegment segment={{ ...segment, content: 'Work 💡' }} nestedDisclosure isStreaming />))
    expect(preview.lastElementChild?.lastElementChild?.textContent).toBe('💡')

    await act(async () => root.render(<ReasoningSegment segment={{ ...segment, content: 'Verify again.' }} nestedDisclosure isStreaming />))
    expect(preview.textContent).toBe('Verify again.')
    expect(preview.querySelector('.reasoning-live-chunk')).toBeNull()
  })

  it('retains the selected Markdown and applies the latest content after selection is cleared', async () => {
    const initial = createSegment({ content: 'Check **this detail**.' })
    await act(async () => root.render(<ReasoningSegment segment={initial} nestedDisclosure isStreaming />))
    await act(async () => container.querySelector('button')!.click())
    const panel = container.querySelector('[data-testid="reasoning-think-content"]')!
    const text = panel.querySelector('strong')!.firstChild!
    const range = document.createRange()
    range.selectNodeContents(text)
    const selection = window.getSelection()!
    await act(async () => {
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })

    const final = { ...initial, content: initial.content + ' Then call the tool.' }
    await act(async () => root.render(<ReasoningSegment segment={final} nestedDisclosure />))
    expect(selection.toString()).toBe('this detail')
    expect(panel.textContent).toBe('Check this detail.')
    expect(container.querySelector('[data-testid="reasoning-think-content"]')).toBe(panel)

    await act(async () => {
      selection.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(panel.textContent).toBe('Check this detail. Then call the tool.')
  })

  it.each([
    ['先查看代码。再验证行为。', '先查看代码。…'],
    ['Is this correct? Check the tests.', 'Is this correct?…'],
    ['Use version 3.14. Then verify.', 'Use version 3.14.…'],
    ['First line\nSecond line', 'First line…'],
    ['One complete sentence.', 'One complete sentence.'],
    ['No sentence punctuation', 'No sentence punctuation'],
    ['  First sentence.  \n ', 'First sentence.']
  ])('previews the first sentence of %s', async (content, expected) => {
    await act(async () => root.render(<ReasoningSegment segment={createSegment({ content })} nestedDisclosure />))
    expect(container.querySelector('button[aria-label="Expand thinking"]')!.textContent).toBe(expected)
  })

  it('allows wheel and touch gestures to reach the outer chat container', async () => {
    await act(async () => root.render(<ReasoningSegment segment={createSegment()} nestedDisclosure />))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand thinking"]')!.click())
    const viewport = container.querySelector('[data-testid="reasoning-think-content"]')!.firstElementChild!
    expect(viewport.classList.contains('overflow-y-auto')).toBe(true)
    expect(viewport.classList.contains('overscroll-contain')).toBe(false)
    const onWheel = vi.fn()
    const onTouchMove = vi.fn()
    container.addEventListener('wheel', onWheel)
    container.addEventListener('touchmove', onTouchMove)
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 })
    const touchMove = new Event('touchmove', { bubbles: true, cancelable: true })
    viewport.dispatchEvent(wheel)
    viewport.dispatchEvent(touchMove)
    expect(onWheel).toHaveBeenCalledOnce()
    expect(onTouchMove).toHaveBeenCalledOnce()
    expect(wheel.defaultPrevented).toBe(false)
    expect(touchMove.defaultPrevented).toBe(false)
  })
})
