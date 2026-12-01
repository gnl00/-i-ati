// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TextSegment } from '../segments/TextSegment'

const parsed = vi.hoisted(() => vi.fn())
vi.mock('react-markdown', async importOriginal => {
  const { default: Markdown } = await importOriginal<typeof import('react-markdown')>()
  return { default: (props: React.ComponentProps<typeof Markdown>): React.ReactElement => {
    parsed(props.children)
    return <Markdown {...props} />
  } }
})
vi.mock('@renderer/features/chat/common/SpeedCodeHighlight', () => ({
  SpeedCodeHighlight: ({ code }: { code: string }): React.ReactElement => <code>{code}</code>
}))

it('reuses completed blocks, preserves Markdown continuations, and replays corrected text', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = async (content: string, typing = true): Promise<void> => {
    await act(async () => root.render(<TextSegment
      segment={{ type: 'text', segmentId: 's', timestamp: 1, content }}
      visibleText={typing ? content : undefined}
      animateOnMount={false}
    />))
  }
  try {
    const prefix = 'Stable `inline` paragraph.\n\n'
    await render(prefix + 'Tail')
    const first = container.querySelector('p')
    parsed.mockClear()
    await render(prefix + 'Tail grows')
    expect(parsed.mock.calls.map(([text]) => text)).toEqual(['Tail grows'])
    expect(container.querySelector('p')).toBe(first)
    const fence = '\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n'
    await render(prefix + 'Tail grows' + fence + 'After')
    expect(container.textContent).toContain('const a = 1\n\nconst b = 2')
    const document = prefix + 'Tail grows' + fence + 'After [ref]\n\n[ref]: https://example.org\n\n- one\n\n- two'
    await render(document)
    const normalize = (html: string): string => html.replace(/>\s+</g, '><')
    const live = normalize(container.innerHTML)
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.org')
    expect(container.querySelectorAll('ul')).toHaveLength(1)
    await render(document, false)
    expect(normalize(container.innerHTML)).toBe(live)
    await render('Corrected `value`.')
    expect(container.querySelectorAll('p')).toHaveLength(1)
    expect(container.querySelector('code')?.textContent).toBe('value')
  } finally {
    await act(async () => root.unmount())
  }
})
