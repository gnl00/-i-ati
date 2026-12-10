import { useState } from 'react'
import './reasoning-live-preview.css'

const PREVIEW_LENGTH = 384

interface PreviewChunk {
  start: number
  end: number
  fade: boolean
}

function previewStart(content: string): number {
  const start = Math.max(0, content.length - PREVIEW_LENGTH)
  return /^[\uDC00-\uDFFF]/u.test(content.charAt(start)) ? start + 1 : start
}

export function ReasoningLivePreview({ content: source }: { content: string }): React.JSX.Element {
  const content = source.replace(/[\uD800-\uDBFF]$/u, '')
  const [preview, setPreview] = useState<{ content: string; chunks: PreviewChunk[] }>(() => ({
    content,
    chunks: content ? [{ start: previewStart(content), end: content.length, fade: true }] : []
  }))
  const start = previewStart(content)
  let chunks = preview.chunks

  if (content !== preview.content) {
    const appended = content.startsWith(preview.content)
    chunks = appended ? chunks.filter(chunk => chunk.end > start) : []
    const nextStart = appended ? Math.max(start, preview.content.length) : start
    if (nextStart < content.length) {
      chunks.push({ start: nextStart, end: content.length, fade: appended })
    }
    setPreview({ content, chunks })
  }

  return (
    <div
      data-testid="reasoning-live-preview"
      className="ml-1.5 flex h-8 min-w-0 flex-col-reverse overflow-hidden border-l border-slate-200/70 pl-3.5 leading-8 dark:border-(--chat-border-standard)"
    >
      <div className="min-w-0 shrink-0 wrap-anywhere">
        {chunks.map(chunk => (
          <span key={chunk.start} className={chunk.fade ? 'reasoning-live-chunk' : undefined}>
            {content.slice(Math.max(start, chunk.start), chunk.end)}
          </span>
        ))}
      </div>
    </div>
  )
}
