import { describe, expect, it } from 'vitest'
import { buildSkillsPrompt } from '@shared/services/skills/SkillPromptBuilder'

describe('buildSkillsPrompt', () => {
  it('returns empty string when no skills are provided', () => {
    expect(buildSkillsPrompt([])).toBe('')
  })

  it('renders available skills list', () => {
    const prompt = buildSkillsPrompt(
      [{ name: 'pdf-processing', description: 'Handle PDFs.' }]
    )
    expect(prompt).toContain('## Available Skills')
    expect(prompt).toContain('- pdf-processing: Handle PDFs.')
  })

  it('renders only discovery metadata rather than skill instructions', () => {
    const prompt = buildSkillsPrompt(
      [{ name: 'data-analysis', description: 'Analyze data.' }]
    )
    expect(prompt).toContain('- data-analysis: Analyze data.')
    expect(prompt).not.toContain('<skill name="data-analysis">')
    expect(prompt).not.toContain('Do work.')
  })
})
