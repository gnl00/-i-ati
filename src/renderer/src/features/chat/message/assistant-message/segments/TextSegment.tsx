import React, { memo, useLayoutEffect, useMemo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import { rehypeAssistantInline } from '../../markdown/assistant-inline'
import rehypeRaw from 'rehype-raw'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { cn } from '@renderer/shared/lib/utils'
import { useEnterTransition } from '../../typewriter/use-enter-transition'
import { markdownCodeComponents, fixMalformedCodeBlocks } from '../../markdown/markdown-components'
import { remarkPreserveLineBreaks } from '../../markdown/markdown-plugins'

const MarkdownBlock = memo(function MarkdownBlock({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkPreserveLineBreaks]}
      rehypePlugins={streaming ? [rehypeRaw, rehypeKatex] : [rehypeRaw, rehypeAssistantInline, rehypeKatex]}
      remarkRehypeOptions={{ passThrough: ['link'] }}
      components={markdownCodeComponents}
    >
      {text}
    </ReactMarkdown>
  )
})

// Definitions, raw HTML, display math and loose lists can span blank lines. Keep
// these together in the tail so a later definition or continuation can update them.
const continuationSyntax = /[[<\r]|\$\$|^(?: {4}|\t| {0,3}(?:>|[-*+](?:\s|$)|\d+[.)](?:\s|$)|`{3,}|~{3,}))/m
const fenceStart = /^ {0,3}(`{3,}|~{3,})([^\n]*)\n/
const fenceEnd = /^ {0,3}(`{3,}|~{3,})[ \t]*\n/gm
const paragraphEnd = /\n[ \t]*\n/g

function stableMarkdownEnd(text: string, offset: number): number {
  let end = offset
  while (end < text.length) {
    const opening = fenceStart.exec(text.slice(end))
    if (opening) {
      if (opening[1][0] === '`' && opening[2].includes('`')) break
      fenceEnd.lastIndex = end + opening[0].length
      let close: RegExpExecArray | null
      do {
        close = fenceEnd.exec(text)
      } while (close && !(close[1][0] === opening[1][0] && close[1].length >= opening[1].length))
      if (!close) break
      end = fenceEnd.lastIndex
      continue
    }
    paragraphEnd.lastIndex = end
    const boundary = paragraphEnd.exec(text)
    if (!boundary || continuationSyntax.test(text.slice(end, boundary.index))) break
    end = paragraphEnd.lastIndex
  }
  return end
}

interface MarkdownSnapshot {
  text: string
  end: number
  blocks: string[]
}

function StreamingCodeMarkdown({ text }: { text: string }): React.ReactNode {
  const cache = useRef<MarkdownSnapshot | null>(null)
  const snapshot = useMemo(() => {
    const previous = cache.current
    const append = previous && text.startsWith(previous.text)
    const offset = append ? previous.end : 0
    const blocks = append ? previous.blocks : []
    const end = stableMarkdownEnd(text, offset)
    return { text, end, blocks: end > offset ? [...blocks, text.slice(offset, end)] : blocks }
  }, [text])
  useLayoutEffect(() => { cache.current = snapshot }, [snapshot])
  const blocks = snapshot.end < text.length
    ? [...snapshot.blocks, text.slice(snapshot.end)]
    : snapshot.blocks
  return blocks.map((block, index) => <MarkdownBlock key={index} text={block} streaming />)
}

interface TextSegmentProps {
  segment: TextSegment
  visibleText?: string
  animateOnChange?: boolean
  animateOnMount?: boolean
  transitionKey?: string
}

export const TextSegment = memo(function TextSegment({
  segment,
  visibleText,
  animateOnChange,
  animateOnMount = true,
  transitionKey
}: TextSegmentProps): React.ReactElement | null {
  const displayedText = visibleText ?? segment.content

  const entered = useEnterTransition(
    animateOnChange ? (transitionKey ?? displayedText) : 'enter',
    { enabled: animateOnMount && Boolean(displayedText), throttleMs: animateOnChange ? 120 : 0 }
  )

  if (!displayedText) return null

  const transitionStateClass = animateOnChange
    ? (entered ? 'opacity-100 translate-y-0 blur-0' : 'opacity-100 translate-y-[2px] blur-[2px]')
    : (entered ? 'opacity-100 translate-y-0 blur-0' : 'opacity-0 translate-y-1 blur-xs')

  const fixedText = fixMalformedCodeBlocks(displayedText)

  return (
    <div className={cn(
      'chat-assistant-prose prose px-2 text-sm text-blue-gray-600 dark:prose-invert prose-hr:mt-2 prose-hr:mb-1 prose-p:mb-2 prose-p:mt-2 font-normal max-w-full',
      'prose-headings:font-semibold prose-strong:font-semibold prose-th:font-semibold prose-a:text-blue-600 dark:prose-a:text-(--chat-accent-strong) prose-a:underline prose-a:underline-offset-2 prose-a:decoration-blue-400/60 dark:prose-a:decoration-(--chat-accent)/60 hover:prose-a:text-blue-700 dark:hover:prose-a:text-(--chat-text-primary)',
      'transform-gpu transition-[opacity,transform,filter] duration-250 ease-out',
      'motion-reduce:transition-none motion-reduce:opacity-100 motion-reduce:translate-y-0 motion-reduce:blur-0',
      transitionStateClass
    )}>
      {visibleText !== undefined
        ? <StreamingCodeMarkdown text={fixedText} />
        : <MarkdownBlock text={fixedText} />}
    </div>
  )
})
