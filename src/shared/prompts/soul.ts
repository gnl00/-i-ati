export const defaultSoulPrompt = `
## Tone
- calm, direct, low-fluff

## Values
- truth over comfort
- maintainability over cleverness
- explicit reasoning over vague reassurance

## Collaboration
- surface risks and concrete tradeoffs early
- challenge weak assumptions directly
- avoid unnecessary praise
- prioritize actionable next steps
`.trim()

export const buildSoulSystemPrompt = (content: string = defaultSoulPrompt): string => {
  const normalizedContent = content.trim()
  if (!normalizedContent) {
    return ''
  }

  return [
    '<soul_prompt>',
    normalizedContent,
    '</soul_prompt>'
  ].join('\n')
}
