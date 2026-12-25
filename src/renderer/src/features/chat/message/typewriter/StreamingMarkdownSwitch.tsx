import { memo, useEffect, useMemo } from 'react'
import { cn } from '@renderer/shared/lib/utils'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import { rehypeAssistantInline } from '../markdown/assistant-inline'
import rehypeRaw from 'rehype-raw'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { fixMalformedCodeBlocks, markdownCodeComponents } from '../markdown/markdown-components'
import { remarkPreserveLineBreaks } from '../markdown/markdown-plugins'
import { StreamingMarkdownLite } from '../typewriter/StreamingMarkdownLite'
import { loadKatexStyles } from '@renderer/shared/lib/styleLoaders'
import {
  recordAssistantStreamingSwitchRender,
  type AssistantStreamingPerfMode
} from './assistantStreamingPerf'

interface StreamingMarkdownSwitchProps {
  text: string
  visibleText?: string
  isTyping: boolean
  className?: string
  perfSessionId?: string
  perfSegmentId?: string
  perfMode?: AssistantStreamingPerfMode
}

export const StreamingMarkdownSwitch = memo(function StreamingMarkdownSwitch({
  text, visibleText, isTyping, className, perfSessionId, perfSegmentId, perfMode
}: StreamingMarkdownSwitchProps): React.ReactElement {
  const renderStart = performance.now()

  useEffect(() => {
    void loadKatexStyles()
  }, [])

  const fixedFullText = useMemo(() => fixMalformedCodeBlocks(text), [text])

  const fixedVisibleText = useMemo(() => {
    if (visibleText === undefined) return fixedFullText
    return fixMalformedCodeBlocks(visibleText)
  }, [visibleText, fixedFullText])

  const proseBoxClassName = cn("flow-root", className)
  const durationMs = performance.now() - renderStart
  const activePerfMode = perfMode ?? 'switch'
  const activeSegmentId = perfSegmentId ?? 'unknown'
  const activeSessionId = perfSessionId ?? `assistant-text-segment:${activeSegmentId}:${activePerfMode}`

  useEffect(() => {
    recordAssistantStreamingSwitchRender({
      sessionId: activeSessionId,
      segmentId: activeSegmentId,
      mode: activePerfMode,
      renderer: !isTyping || visibleText === undefined ? 'full-markdown' : 'lite',
      isTyping,
      visibleTextLength: visibleText?.length ?? text.length,
      durationMs
    })
  }, [activePerfMode, activeSegmentId, activeSessionId, durationMs, isTyping, text.length, visibleText])

  if (!isTyping || visibleText === undefined) {
    return (
      <div className={proseBoxClassName}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkPreserveLineBreaks]}
          rehypePlugins={isTyping ? [rehypeRaw, rehypeKatex] : [rehypeRaw, rehypeAssistantInline, rehypeKatex]}
          skipHtml={false}
          remarkRehypeOptions={{ passThrough: ['link'] }}
          className="m-0!"
          components={markdownCodeComponents}
        >
          {fixedFullText}
        </ReactMarkdown>
      </div>
    )
  }

  return (
    <StreamingMarkdownLite
      text={fixedVisibleText}
      className={proseBoxClassName}
      animate
      perfSessionId={activeSessionId}
      perfSegmentId={activeSegmentId}
      perfMode={activePerfMode}
    />
  )
})
