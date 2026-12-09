export const buildSkillsSystemPrompt = (skillsContext: string): string => {
  const normalizedContext = skillsContext.trim()
  if (!normalizedContext) {
    return ''
  }

  return [
    '<skills_system>',
    '- Load a skill via `load_skill` when its description matches the task and its instructions are not already in context.',
    '- `<loaded_skills_context>` lists active names and paths only; follow loaded instructions, reuse returned content, and ground claims in it.',
    '',
    normalizedContext,
    '</skills_system>'
  ].join('\n')
}
