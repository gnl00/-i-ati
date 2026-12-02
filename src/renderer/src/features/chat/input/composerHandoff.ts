export interface ComposerHandoff {
  text: string
  attachments: TextAttachment[]
  pastePositions: [string, number][]
  selection: [number, number] | null
  focused: boolean
}

let restored: ComposerHandoff | null = null
let reader: (() => ComposerHandoff) | null = null

export function restoreComposerDraft(draft: ComposerHandoff): void {
  restored = draft
}

export function getInitialComposerDraft(): ComposerHandoff | null {
  return restored
}

export function registerComposerCapture(capture: () => ComposerHandoff): () => void {
  restored = null
  reader = capture
  return () => { if (reader === capture) reader = null }
}

export function captureComposerDraft(): ComposerHandoff {
  if (!reader) throw new Error('Chat composer is still opening')
  return reader()
}
