import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHAT_RENDER_EVENTS as E } from '@shared/chat/render-events'
import type { RunEvent, RunEventEnvelope, RunEventPayloads, RunEventType } from '@shared/run/events'
import { applyMessageSegmentPatchToEntity, expandPreviewAppend } from '@shared/run/messagePatch'
import { DesktopPreviewTransport } from '../desktopPreviewTransport'

function envelope<K extends RunEventType>(type: K, payload: RunEventPayloads[K], sequence: number): RunEventEnvelope<K> {
  return { type, payload, submissionId: 's', chatUuid: 'c', timestamp: sequence, sequence }
}

function text(content: string): TextSegment {
  return { type: 'text', segmentId: 'preview:t', timestamp: 1, content }
}

function snapshot(segments: MessageSegment[], content: string, sequence: number): RunEvent {
  return envelope(E.PREVIEW_UPDATED, {
    message: { body: { role: 'assistant', segments, content, typewriterCompleted: false } }
  }, sequence)
}

function patch(segment: MessageSegment, content: string | undefined, sequence: number): RunEvent {
  return envelope(E.PREVIEW_SEGMENT_UPDATED, { patch: { segment, content, typewriterCompleted: false } }, sequence)
}

afterEach(() => vi.useRealTimers())

describe('desktop preview transport', () => {
  it('shows the first segment immediately and sends each new character once across timed batches', () => {
    vi.useFakeTimers()
    const sent: RunEvent[] = []
    const transport = new DesktopPreviewTransport(event => sent.push(event))
    const first = '  '
    transport.deliver(snapshot([text(first)], first, 1))
    let content = first
    for (let i = 1; i <= 2048; i++) {
      content += 'abcdefgh'
      transport.deliver(patch(text(content), content, i + 1))
      if (i === 1024) vi.advanceTimersByTime(16)
    }
    expect(sent.map(event => event.type)).toEqual([E.PREVIEW_UPDATED, E.PREVIEW_SEGMENT_APPENDED])
    transport.deliver(envelope(E.PREVIEW_CLEARED, {}, 2050))
    const [initial, ...remaining] = sent
    if (initial.type !== E.PREVIEW_UPDATED) throw Error('missing initial snapshot')
    let current = initial.payload.message
    let bytes = 0
    for (const event of remaining) {
      if (event.type !== E.PREVIEW_SEGMENT_APPENDED) continue
      bytes += event.payload.text.length
      current = applyMessageSegmentPatchToEntity(current, expandPreviewAppend(current, event.payload)!)
    }
    expect(current.body.segments).toEqual([text(content)])
    expect(current.body.content).toBe(content)
    expect(bytes).toBe(2048 * 8)
    expect(sent.map(event => event.sequence)).toEqual([1, 1025, 2049, 2050])
    vi.runAllTimers()
    transport.replay()
    expect(sent).toHaveLength(4)
  })

  it('replays pending reasoning as one snapshot and preserves a later structural change and abort', () => {
    vi.useFakeTimers()
    const sent: RunEvent[] = []
    const transport = new DesktopPreviewTransport(event => sent.push(event))
    const reasoning = (content: string): ReasoningSegment => ({
      type: 'reasoning', segmentId: 'preview:r', timestamp: 1, content
    })
    transport.deliver(snapshot([reasoning(' ')], '', 1))
    transport.deliver(patch(reasoning(' why'), undefined, 2))
    transport.replay('another-run')
    transport.replay('s')
    expect(sent[1]).toMatchObject({ type: E.PREVIEW_UPDATED, payload: { message: { body: { content: '', segments: [reasoning(' why')] } } } })
    transport.deliver(patch(reasoning(' why?'), undefined, 3))
    transport.deliver(snapshot([reasoning(' why?'), text('a')], 'a', 4))
    transport.deliver(patch(text('ab'), 'ab', 5))
    transport.deliver(envelope('run.aborted', {}, 6))
    expect(sent.map(e => e.type)).toEqual([E.PREVIEW_UPDATED, E.PREVIEW_UPDATED, E.PREVIEW_SEGMENT_APPENDED,
      E.PREVIEW_UPDATED, E.PREVIEW_SEGMENT_APPENDED, 'run.aborted'])
    expect(sent[2]).toMatchObject({ payload: { segmentType: 'reasoning', offset: 4, text: '?' } })
    expect(sent[4]).toMatchObject({ payload: { segmentType: 'text', offset: 1, contentOffset: 1, text: 'b' } })
    transport.replay()
    vi.runAllTimers()
    expect(sent).toHaveLength(6)
  })

  it('replaces the snapshot for corrected text with the same length', () => {
    vi.useFakeTimers()
    const send = vi.fn()
    const transport = new DesktopPreviewTransport(send)
    transport.deliver(snapshot([text('abc')], 'abc', 1))
    transport.deliver(patch(text('axc'), 'axc', 2))
    vi.advanceTimersByTime(16)
    expect(send.mock.lastCall?.[0]).toMatchObject({
      type: E.PREVIEW_UPDATED, payload: { message: { body: { content: 'axc' } } }
    })
  })

  it.each([E.MESSAGE_CREATED, E.MESSAGE_UPDATED])('replaces the recovered preview with an assistant %s', type => {
    vi.useFakeTimers()
    const sent: RunEvent[] = []
    const transport = new DesktopPreviewTransport(event => sent.push(event))
    transport.deliver(snapshot([text('before')], 'before', 1))
    transport.deliver(envelope(E.MESSAGE_CREATED, {
      message: { body: { role: 'user', content: 'prompt', segments: [] } }
    }, 2))
    transport.replay()
    expect(sent.at(-1)?.type).toBe(E.PREVIEW_UPDATED)

    transport.deliver(patch(text('before commit'), 'before commit', 3))
    transport.deliver(envelope(type, {
      message: { id: 1, body: { role: 'assistant', content: 'before commit', segments: [] } }
    }, 4))
    expect(sent.map(event => event.type)).toEqual([
      E.PREVIEW_UPDATED, E.MESSAGE_CREATED, E.PREVIEW_UPDATED, E.PREVIEW_SEGMENT_APPENDED, type
    ])
    vi.runAllTimers()
    transport.replay()
    expect(sent).toHaveLength(5)
  })
})
