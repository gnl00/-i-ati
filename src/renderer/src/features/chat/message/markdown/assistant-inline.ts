import type { ExtraProps } from 'react-markdown'
import type rehypeRaw from 'rehype-raw'

type Element = NonNullable<ExtraProps['node']>
type Child = Element['children'][number]
type Root = ReturnType<ReturnType<typeof rehypeRaw>>

const progress =
  /^(?:进度|完成度|完成率|占比|覆盖率|progress|completion(?: rate)?|share|coverage)$/i
const higherBetter =
  /^(?:完成度|完成率|成功率|准确率|覆盖率|throughput|accuracy|completion|success rate|coverage|吞吐量)$/i
const lowerBetter = /^(?:延迟|耗时|错误率|失败率|latency|duration|error rate|failure rate)$/i
const trend = /^(?:趋势|走势|时间序列|trend|history|time series)$/i
const trendPrefix =
  /(?:^|[\s，。])(?:[\u4e00-\u9fff]{0,12}(?:趋势|走势|时间序列)|trend|history|time series)\s*[:：]\s*$/i
const series = /\[\s*\d+(?:\.\d+)?(?:\s*,\s*\d+(?:\.\d+)?){2,23}\s*\]/
const token =
  /(?<![\w#/.?=&-])(?:#(?:[a-f\d]{6}|[a-f\d]{3})|(?:(?:Cmd|Command|Ctrl|Control|Shift|Alt|Option|Meta|Win)\+){1,4}(?:[a-z\d]|F(?:[1-9]|1[0-2])|Enter|Return|Space|Tab|Esc|Backspace|Delete|Arrow(?:Up|Down|Left|Right))|[⌘⌥⇧⌃]{1,4}[a-z\d])(?![\w+/#-])/gi

function text(value: string): Child {
  return { type: 'text', value }
}

function span(name: string, children: Child[], style?: string): Element {
  return {
    type: 'element',
    tagName: 'span',
    children,
    properties: { className: [name], ...(style ? { style } : {}) }
  }
}

function shortcut(value: string): Element {
  const keys = /^[⌘⌥⇧⌃]/.test(value) ? Array.from(value) : value.split(/(\+)/)
  return span(
    'md-keys',
    keys.map((key) =>
      key === '+'
        ? text(key)
        : {
            type: 'element',
            tagName: 'kbd',
            properties: {},
            children: [text(key)]
          }
    )
  )
}

function chart(value: string): Element | undefined {
  const numbers = value.slice(1, -1).split(',').map(Number)
  const max = Math.max(...numbers)
  if (!Number.isFinite(max) || max === 0) return
  const bars = span(
    'md-bars',
    numbers.map((n) => span('md-bar', [], `height:${100 * (n / max)}%`))
  )
  bars.properties.ariaHidden = 'true'
  return span('md-trend', [bars, text(value)])
}

function decorate(value: string, code: boolean, prefix: string, column: string): Child[] {
  // Unfenced JSON fields and common shell lines may also contain valid color literals.
  if (/^\s*(?:"[^"]+"\s*:|[{$>]|(?:echo|printf|curl|git|npm|pnpm|export)\s)/.test(value)) {
    return [text(value)]
  }
  const match = value.match(series)
  if (match && (!code || value === match[0])) {
    const before = value.slice(0, match.index)
    if (trendPrefix.test(prefix + before) || (trend.test(column) && value === match[0])) {
      const plot = chart(match[0])
      if (plot) return [text(before), plot, text(value.slice(before.length + match[0].length))]
    }
  }
  if (code && /^(?:Enter|Return|Esc|Tab|Backspace|Delete|Space)$/.test(value)) {
    return [shortcut(value)]
  }
  const result: Child[] = []
  let start = 0
  for (const { 0: raw, index } of value.matchAll(token)) {
    if (code && raw !== value) continue
    if (
      /^#\d{3}(?:\d{3})?$/.test(raw) &&
      !code &&
      !/(?:色|color)\s*[:：]?\s*$/i.test(value.slice(0, index))
    )
      continue
    if (index > start) result.push(text(value.slice(start, index)))
    result.push(
      raw.startsWith('#') ? span('md-color', [text(raw)], `--swatch:${raw}`) : shortcut(raw)
    )
    start = index + raw.length
  }
  if (start < value.length) result.push(text(value.slice(start)))
  return result
}

function cells(row: Element): Element[] {
  return row.children.filter(
    (node): node is Element =>
      node.type === 'element' && (node.tagName === 'th' || node.tagName === 'td')
  )
}

function label(node: Element): string {
  return node.children
    .map((child) =>
      child.type === 'text' ? child.value : child.type === 'element' ? label(child) : ''
    )
    .join('')
    .trim()
}

function enhanceTable(table: Element): void {
  let headers: string[] = []
  for (const group of table.children) {
    if (group.type !== 'element') continue
    for (const row of group.children) {
      if (row.type !== 'element' || row.tagName !== 'tr') continue
      const columns = cells(row)
      if (group.tagName === 'thead') headers = columns.map(label)
      columns.forEach((cell, index) => {
        const header = headers[index] ?? ''
        const value = label(cell)
        const numericCell = cell.children.every(
          (child) =>
            child.type === 'text' ||
            (child.type === 'element' && ['strong', 'em', 'code'].includes(child.tagName))
        )
        visit(cell, header)
        if (!numericCell || cell.tagName !== 'td' || !/^[+-]?\d+(?:\.\d+)?%$/.test(value)) return
        const amount = Number(value.slice(0, -1))
        if (!Number.isFinite(amount)) return
        if (progress.test(header) && /^\d/.test(value) && amount <= 100) {
          cell.children = [span('md-progress', cell.children, `--progress:${amount}%`)]
          return
        }
        if (!/^[+-]/.test(value) || !amount) return
        const metric =
          header.match(/^(.+?)\s*(?:变化|变动|同比|环比| change| delta)$/i)?.[1] ??
          (/^(变化|变动|同比|环比|change|delta)$/i.test(header) ? label(columns[0]) : '')
        if (!higherBetter.test(metric) && !lowerBetter.test(metric)) return
        const better = higherBetter.test(metric) === amount > 0
        cell.children = [span(better ? 'md-better' : 'md-worse', cell.children)]
      })
    }
  }
}

// Walk only prose containers. Links, fenced code, KaTeX and other embedded trees stay opaque.
function visit(node: Root | Element, column = '', prefix = ''): void {
  const code = node.type === 'element' && node.tagName === 'code'
  if (code && node.properties.className) return
  const result: Child[] = []
  for (const child of node.children) {
    if (child.type === 'doctype') continue
    if (child.type === 'text') {
      if (/[#⌘⌥⇧⌃+[]/.test(child.value) || code) {
        result.push(...decorate(child.value, code, prefix, column))
      } else {
        result.push(child)
      }
      prefix = child.value
      continue
    }
    if (child.type === 'element') {
      if (child.tagName === 'table') enhanceTable(child)
      else if (/^(p|ul|ol|li|blockquote|strong|em|del|h[1-6]|code)$/.test(child.tagName)) {
        visit(child, column, prefix)
      }
      prefix = child.tagName === 'strong' ? label(child) : ''
    }
    result.push(child)
  }
  node.children = result
}

export function rehypeAssistantInline() {
  return (tree: Root): void => visit(tree)
}
