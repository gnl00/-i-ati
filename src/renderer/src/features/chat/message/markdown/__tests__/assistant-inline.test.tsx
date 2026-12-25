// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { AssistantTextSegmentContent } from '../../assistant-message/renderers/AssistantTextSegmentContent'
import { UserMessage } from '../../user-message'

vi.mock('@renderer/shared/components/ui/message-scroller', () => ({
  useMessageScroller: (): { scrollToMessage: ReturnType<typeof vi.fn> } => ({
    scrollToMessage: vi.fn()
  })
}))
vi.mock('../../message-operations', () => ({ MessageOperations: (): null => null }))

function render(content: string, typing = false, user = false): HTMLDivElement {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(
    user ? (
      <UserMessage
        index={0}
        message={{ role: 'user', content, segments: [] }}
        isLatest={false}
        isHovered={false}
        onHover={() => {}}
        onCopyClick={() => {}}
      />
    ) : (
      <AssistantTextSegmentContent
        segment={{ type: 'text', timestamp: 1, segmentId: 'sample', content }}
        isTyping={typing}
        visibleText={typing ? content : undefined}
        animateOnMount={false}
      />
    )
  )
  return root
}

it.each(['主色 #5267E8，按 Cmd+Shift+P。', '主色 `#5267E8`，按 `Cmd+Shift+P`。'])(
  'preserves selectable source while adding swatches and keycaps to %s',
  (content) => {
    const root = render(content)
    expect(root.textContent).toBe('主色 #5267E8，按 Cmd+Shift+P。')
    expect(root.querySelector('.md-color')?.textContent).toBe('#5267E8')
    expect([...root.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual([
      'Cmd',
      'Shift',
      'P'
    ])
    expect(render(content, true).querySelector('.md-color,kbd')).toBeNull()
    expect(render(content, false, true).querySelector('.md-color,kbd')).toBeNull()
  }
)

it('uses labeled columns and interprets lower latency as an improvement', () => {
  const root = render(
    '| 页面 | 完成度 | 延迟变化 | 数值 | 变化 |\n|---|---|---|---|---|\n| 首页 | 92% | -12% | 64% | +4% |\n| 搜索 | 120% | +5% | 50% | -6% |'
  )
  expect(root.querySelectorAll('.md-progress')).toHaveLength(1)
  expect(root.querySelector('.md-progress')?.textContent).toBe('92%')
  expect(root.querySelector('.md-better')?.textContent).toBe('-12%')
  expect(root.querySelector('.md-worse')?.textContent).toBe('+5%')
  expect(root.querySelectorAll('.md-better,.md-worse')).toHaveLength(2)
})

it('only plots labeled series and keeps all original numbers', () => {
  const root = render('趋势：`[23, 19, 12, 3]`\n参数：[1,2,3]\n趋势：[4,5,')
  expect(root.querySelectorAll('.md-trend')).toHaveLength(1)
  expect(root.querySelector('.md-trend')?.textContent).toBe('[23, 19, 12, 3]')
})

it('leaves technical literals, links, math and ordinary data alone', () => {
  const root = render(
    '75% [1,2,3] #1234 #abcdef0 [Cmd+P](https://example.org) `echo #fff` `{"color":"#fff"}` $$x^2$$\n\n```css\na { color: #fff }\n```'
  )
  expect(root.querySelector('.md-color,kbd,.md-progress,.md-trend')).toBeNull()
  expect(root.querySelector('.katex')).toBeTruthy()
})

it('does not decorate raw JSON, shell commands or issue references', () => {
  const root = render(
    '{"color": "#fff", "binding": "Cmd+S"}\n\necho #abcdef\n\nIssue #123 and PR #123456'
  )
  expect(root.querySelector('.md-color,kbd')).toBeNull()
})

it('handles explicit trend columns and only known metric directions', () => {
  const root = render(
    '| Metric | Change | Trend |\n|---|---|---|\n| Latency | -15% | [5,4,3] |\n| Requests | +12% | [0,0,0] |'
  )
  expect(root.querySelectorAll('.md-better')).toHaveLength(1)
  expect(root.querySelector('.md-better')?.textContent).toBe('-15%')
  expect(root.querySelectorAll('.md-trend')).toHaveLength(1)
})
