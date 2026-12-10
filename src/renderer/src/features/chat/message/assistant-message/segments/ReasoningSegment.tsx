import React, { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { motion, useReducedMotion } from 'framer-motion'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { SizeAnimatedPanel } from '@renderer/shared/components/ui/size-animated-panel'
import { formatDuration } from '@renderer/shared/lib/formatDuration'
import { cn } from '@renderer/shared/lib/utils'
import { StreamingMarkdownLite } from '@renderer/features/chat/message/typewriter/StreamingMarkdownLite'
import { useReasoningTypewriter } from '@renderer/features/chat/message/typewriter/useReasoningTypewriter'
import { fixMalformedCodeBlocks } from '../../markdown/markdown-components'
import { remarkPreserveLineBreaks } from '../../markdown/markdown-plugins'
import { useReasoningDisclosureChoice } from '../ReasoningDisclosureContext'
import { ReasoningLivePreview } from './ReasoningLivePreview'

interface ReasoningSegmentProps {
  segment: ReasoningSegment
  isStreaming?: boolean
  nestedDisclosure?: boolean
  disclosureKeys?: readonly string[]
  onTypingChange?: () => void
}

interface ReasoningSegmentPanelProps {
  content: string
  streamingPresentation: boolean
  inline?: boolean
}

const REASONING_PROSE_CLASS_NAME = cn(
  'prose prose-sm max-w-none',
  'prose-slate dark:prose-invert',
  'text-[12.5px] leading-6 text-slate-500 dark:text-(--chat-text-body)',
  'prose-p:my-1.5 prose-p:leading-6',
  'prose-code:rounded-sm prose-code:bg-slate-200/38 prose-code:px-1 prose-code:py-0.5 prose-code:text-[10px] prose-code:text-slate-700',
  'dark:prose-code:bg-(--chat-surface-raised) dark:prose-code:text-(--chat-text-body)',
  'prose-hr:my-2 prose-hr:border-slate-200 dark:prose-hr:border-(--chat-border-subtle)',
  'prose-strong:font-semibold prose-strong:text-slate-700 dark:prose-strong:text-(--chat-text-primary)'
)

export const ReasoningSegmentPanel: React.FC<ReasoningSegmentPanelProps> = ({
  content,
  streamingPresentation,
  inline = false
}) => {
  const fixedContent = React.useMemo(() => fixMalformedCodeBlocks(content), [content])

  return (
    <div
      data-testid="reasoning-think-content"
      className={cn(
        'relative',
        inline ? '[&_.prose>:first-child]:mt-0' : 'border-l border-slate-200/70 pl-3 dark:border-(--chat-border-standard)'
      )}
    >
      <div
        className="max-h-[min(456px,calc(100vh-160px))] overflow-y-auto pr-1"
      >
        {streamingPresentation ? (
          <StreamingMarkdownLite
            text={fixedContent}
            className={REASONING_PROSE_CLASS_NAME}
            animate={false}
          />
        ) : (
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkPreserveLineBreaks]}
            skipHtml={false}
            className={REASONING_PROSE_CLASS_NAME}
          >
            {fixedContent}
          </ReactMarkdown>
        )}
      </div>
    </div>
  )
}

export function getReasoningDurationMs(
  segment: ReasoningSegment,
  isStreaming: boolean,
  liveNow: number
): number | undefined {
  if (typeof segment.timestamp !== 'number') return undefined
  if (typeof segment.endedAt === 'number' && segment.endedAt >= segment.timestamp) {
    return segment.endedAt - segment.timestamp
  }
  if (isStreaming) return Math.max(0, liveNow - segment.timestamp)
  return undefined
}

export function formatReasoningDurationText(durationMs: number | undefined): string | undefined {
  return durationMs != null ? formatDuration(Math.max(1, Math.ceil(durationMs / 1000))) : undefined
}

export function useReasoningDurationText(
  segment: ReasoningSegment,
  isStreaming: boolean
): string | undefined {
  const [liveNow, setLiveNow] = React.useState(() => Date.now())

  React.useEffect(() => {
    if (!isStreaming) return
    setLiveNow(Date.now())
    const timer = window.setInterval(() => setLiveNow(Date.now()), 250)
    return (): void => window.clearInterval(timer)
  }, [isStreaming])

  const durationMs = React.useMemo(
    () => getReasoningDurationMs(segment, isStreaming, liveNow),
    [isStreaming, liveNow, segment]
  )
  return formatReasoningDurationText(durationMs)
}

function ExpandedReasoning({
  content,
  panelId,
  animate
}: {
  content: string
  panelId: string
  animate: boolean
}): React.JSX.Element {
  const panel = React.useRef<HTMLDivElement>(null)
  const lastDisplayed = React.useRef(content)
  const pickingText = React.useRef(false)
  const [reading, setReading] = React.useState(false)
  const visibleContent = reading ? lastDisplayed.current : content

  React.useLayoutEffect(() => {
    lastDisplayed.current = visibleContent
  }, [visibleContent])

  React.useEffect(() => {
    const readSelection = (): void => {
      const selection = window.getSelection()
      setReading(pickingText.current || Boolean(
        panel.current && selection && !selection.isCollapsed &&
        selection.rangeCount && selection.getRangeAt(0).intersectsNode(panel.current)
      ))
    }
    const releasePointer = (): void => {
      if (!pickingText.current) return
      pickingText.current = false
      readSelection()
    }
    document.addEventListener('selectionchange', readSelection)
    window.addEventListener('pointerup', releasePointer)
    window.addEventListener('pointercancel', releasePointer)
    window.addEventListener('blur', releasePointer)
    return (): void => {
      document.removeEventListener('selectionchange', readSelection)
      window.removeEventListener('pointerup', releasePointer)
      window.removeEventListener('pointercancel', releasePointer)
      window.removeEventListener('blur', releasePointer)
    }
  }, [])

  return (
    <motion.div
      ref={panel}
      id={panelId}
      data-reasoning-reader=""
      initial={animate ? { y: -24, opacity: 0.35 } : false}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: animate ? 0.22 : 0, ease: [0.22, 1, 0.36, 1] }}
      className="ml-5.5 min-w-0"
      onPointerDown={event => {
        if (event.button !== 0) return
        pickingText.current = true
        setReading(true)
      }}
    >
      <ReasoningSegmentPanel content={visibleContent} streamingPresentation={false} inline />
    </motion.div>
  )
}

function WorkReasoningSegment({
  segment,
  isStreaming = false,
  disclosureKeys
}: ReasoningSegmentProps): React.JSX.Element {
  const [expanded, setExpanded] = useReasoningDisclosureChoice(disclosureKeys ?? [segment.segmentId])
  const shouldReduceMotion = useReducedMotion()
  const animateDisclosure = React.useRef(false)
  const panelId = React.useId()
  const isOpen = expanded === true
  const showLivePreview = isStreaming && expanded === undefined
  const content = segment.content.trim()
  const firstSentence = content.match(/^.*?(?:[。！？!?]+|\.+(?=\s|$)|\n|$)/s)?.[0].trim() ?? content
  const preview = firstSentence + (firstSentence.length < content.length ? '…' : '')
  const animate = animateDisclosure.current && !shouldReduceMotion

  return (
    <div data-testid="reasoning-segment" className="relative min-w-0 px-2 text-[12.5px] leading-6 text-slate-500 dark:text-(--chat-text-secondary)">
      {isOpen && (
        <div
          data-testid="reasoning-guide"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-[14.5px] top-8 border-l border-slate-200/70 dark:border-(--chat-border-standard)"
        />
      )}
      <button
        type="button"
        aria-label={isOpen ? 'Collapse thinking' : 'Expand thinking'}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={event => {
          animateDisclosure.current = event.detail > 0 && !shouldReduceMotion
          setExpanded(!isOpen)
        }}
        className="group/reasoning relative z-10 flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left transition-colors duration-150 hover:bg-slate-100/70 hover:text-slate-600 focus-visible:ring-2 focus-visible:ring-slate-400 dark:hover:bg-(--chat-surface-hover) dark:hover:text-(--chat-text-body) motion-reduce:transition-none"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('h-3.5 w-3.5 shrink-0 p-0.5 text-slate-400 transition-[color,opacity] duration-150 group-hover/reasoning:text-slate-600 group-hover/reasoning:opacity-80 group-focus-visible/reasoning:opacity-80 dark:text-(--chat-text-secondary) dark:group-hover/reasoning:text-(--chat-text-body) motion-reduce:transition-none', isOpen ? 'rotate-90 opacity-80' : 'opacity-30')}
        />
        {isOpen ? (
          <motion.span
            initial={animate ? { clipPath: 'inset(0 100% 0 0)', x: -6, opacity: 0.2 } : false}
            animate={{ clipPath: 'inset(0 0% 0 0)', x: 0, opacity: 1 }}
            transition={{ duration: animate ? 0.22 : 0, ease: [0.22, 1, 0.36, 1] }}
            className="min-w-0"
          >
            Hide
          </motion.span>
        ) : <span className="min-w-0 truncate">{showLivePreview ? 'Thinking…' : preview}</span>}
      </button>
      {showLivePreview && <ReasoningLivePreview content={segment.content} />}
      {isOpen && <ExpandedReasoning content={segment.content} panelId={panelId} animate={animate} />}
    </div>
  )
}

const StandaloneReasoningSegment: React.FC<ReasoningSegmentProps> = ({
  segment,
  isStreaming = false,
  onTypingChange
}) => {
  const [isOpen, setIsOpen] = React.useState(isStreaming)
  const wasStreaming = React.useRef(isStreaming)
  const shouldReduceMotion = useReducedMotion()
  const durationText = useReasoningDurationText(segment, isStreaming)
  const panelId = React.useId()
  const shouldUseStreamingPresentation = isStreaming && !shouldReduceMotion
  const { visibleContent } = useReasoningTypewriter({
    segmentId: segment.segmentId,
    content: segment.content,
    enabled: shouldUseStreamingPresentation && isOpen,
    isStreaming,
    reducedMotion: Boolean(shouldReduceMotion),
    onTypingChange
  })
  const panelContent = shouldUseStreamingPresentation && isOpen
    ? visibleContent
    : segment.content

  React.useLayoutEffect(() => {
    if (wasStreaming.current === isStreaming) return
    wasStreaming.current = isStreaming
    setIsOpen(isStreaming)
  }, [isStreaming])

  return (
    <div
      data-testid="reasoning-segment"
      className="my-1.5 w-full max-w-full"
    >
      <button
        type="button"
        aria-label={`Toggle ${isStreaming ? 'Thinking' : 'Thought'}`}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={() => setIsOpen(current => !current)}
        className={cn(
          'group/support flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left outline-hidden',
          'text-slate-500 dark:text-(--chat-text-body)',
          'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-400/65 dark:focus-visible:ring-slate-500/75'
        )}
      >
        <span
          data-testid="reasoning-label"
          className="shrink-0 text-[10.5px] font-semibold leading-none tracking-wide"
        >
          {isStreaming ? 'Thinking' : 'Thought'}
        </span>
        {durationText ? (
          <span
            data-testid="reasoning-duration"
          className="ml-auto shrink-0 text-[10.5px] font-medium leading-none tabular-nums text-slate-400 dark:text-(--chat-text-secondary)"
          >
          {durationText}
          </span>
        ) : null}
        <span
          data-testid="reasoning-chevron"
          className={cn(
            'inline-flex shrink-0 items-center justify-center text-slate-400 dark:text-(--chat-text-secondary)',
            !durationText && 'ml-auto'
          )}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none',
              isOpen && 'rotate-180'
            )}
          />
        </span>
      </button>
      <div
        data-testid="reasoning-hairline"
        className="w-full border-b border-slate-200/70 dark:border-(--chat-border-subtle)"
      />
      <SizeAnimatedPanel
        id={panelId}
        expanded={isOpen}
        reducedMotion={Boolean(shouldReduceMotion)}
        className="mt-1"
        data-testid="reasoning-inline-panel"
      >
        <div className="px-2 py-2">
          <ReasoningSegmentPanel
            content={panelContent}
            streamingPresentation={shouldUseStreamingPresentation}
          />
        </div>
      </SizeAnimatedPanel>
    </div>
  )
}

export const ReasoningSegment = memo((props: ReasoningSegmentProps) => (
  props.nestedDisclosure ? <WorkReasoningSegment {...props} /> : <StandaloneReasoningSegment {...props} />
))
ReasoningSegment.displayName = 'ReasoningSegment'
