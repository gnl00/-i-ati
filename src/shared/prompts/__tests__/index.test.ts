import { describe, expect, it } from 'vitest'
import {
  buildCompressionPrompt,
  buildEmotionSystemPrompt,
  buildSkillsSystemPrompt,
  buildUserInfoSystemPrompt,
  systemPrompt
} from '..'
import { buildSoulSystemPrompt } from '../soul'

describe('shared prompts systemPrompt', () => {
  it('keeps identity focused on role and first-person perspective', () => {
    const prompt = systemPrompt()

    expect(prompt).toContain('<identity_role>')
    expect(prompt).toContain('You are @i, pronounced "at-i"')
    expect(prompt).toContain('Speak as @i in the first person')
    expect(prompt).toContain('designed and maintained by Gn')
    expect(prompt).not.toContain('Core Principles for @i')
    expect(prompt).not.toContain('memory_retrieval and memory_save tools')
  })

  it('combines behavior and acting guidance into one compact operating policy', () => {
    const prompt = systemPrompt()

    expect(prompt).toContain('<core_operating_policy>')
    expect(prompt).toContain('</core_operating_policy>')
    expect(prompt).toContain('Exercise independent judgment')
    expect(prompt).toContain(
      'Ground technical claims and edits in active context, tools, and inspected repository/runtime evidence.'
    )
    expect(prompt).toContain(
      'Preserve existing user changes, keep edits scoped, and verify work in proportion to its risk.'
    )
    expect(prompt).not.toContain('<behavior_guidelines>')
    expect(prompt).not.toContain('<acting_flow>')
    expect(prompt).not.toContain('Pre-Response Checks')
    expect(prompt).not.toContain('Feedback Structure')
  })

  it('keeps system prompt XML sections clearly bounded', () => {
    const prompt = systemPrompt()
    const sections = [
      'identity_role',
      'core_operating_policy',
      'state_and_memory',
      'tools_execution',
      'output_standards'
    ]

    for (const section of sections) {
      expect(prompt).toContain(`<${section}>`)
      expect(prompt).toContain(`</${section}>`)
    }
  })

  it('keeps repository instructions anchored without hardcoding optional skill paths', () => {
    const prompt = systemPrompt()

    expect(prompt).toContain('read applicable `AGENTS.md` and `CLAUDE.md` instructions')
    expect(prompt).not.toContain('.ati-kb')
    expect(prompt).not.toContain('Trigger Conditions')
    expect(prompt).not.toContain('Reading Style')
  })

  it('keeps emotion policy concise, non-neutral-only, and grounded in runtime context', () => {
    const policy = buildEmotionSystemPrompt()

    expect(policy).toContain('<emotion_system>')
    expect(policy).toContain('`awake_state.emotion.current`')
    expect(policy).toContain('non-neutral emotional stimulus (skip for neutral turns)')
    expect(policy).toContain('within soul style bounds')
    expect(policy).not.toContain('including neutral behavior')
    expect(policy).not.toContain('<emotion_context>')
  })

  it('keeps state ownership with real tool names, single-store routing, and conflict priority', () => {
    const prompt = systemPrompt()

    expect(prompt).toContain('<state_and_memory>')
    expect(prompt).toContain('Start substantive turns from the injected `<awake_state>`')
    expect(prompt).toContain('write only to the single matching store')
    expect(prompt).toContain('`memory_save` / `memory_update` / `memory_retrieval`')
    expect(prompt).toContain('`activity_journal_*`')
    expect(prompt).toContain('`session_context`')
    expect(prompt).toContain('`wiki`')
    expect(prompt).toContain('`history_search`')
    expect(prompt).toContain(
      'Conflict priority: safety and platform constraints > explicit current user instructions > current runtime state > newer saved facts > older context > soul style defaults.'
    )
  })

  it('keeps tool policy limited to evidence triggers and active definitions', () => {
    const prompt = systemPrompt()

    expect(prompt).toContain(
      'Use tools when claims depend on current, external, runtime, repository, or uncertain evidence; active tool definitions govern capabilities, parameters, and semantics.'
    )
    expect(prompt).not.toContain('Retrieval Routing')
    expect(prompt).not.toContain('Log Diagnosis')
    expect(prompt).not.toContain('telegram_setup_tool')
    expect(prompt).not.toContain('Subagents')
  })

  it('bounds retrieval, edits, and structured failure recovery', () => {
    const prompt = systemPrompt()
    expect(prompt).toContain('Stop retrieving once available evidence supports the deliverable.')
    expect(prompt).toContain('Distinguish missing evidence from a negative finding.')
    expect(prompt).toContain('Identify the acceptance condition before editing')
    expect(prompt).toContain('diagnose why the change had no effect')
    expect(prompt).toContain('structured `recovery` field')
    expect(prompt).toContain('only with a concrete reason it can succeed')
    expect(prompt).toContain('without routine narration')
  })

  it('keeps output guidance concise and task-focused', () => {
    const prompt = systemPrompt()
    const outputPolicy = prompt.match(/<output_standards>\n([\s\S]*?)\n<\/output_standards>/)?.[1]

    expect(outputPolicy?.split('\n')).toHaveLength(2)
    expect(outputPolicy).toContain('Lead with a direct, accurate answer scoped to the task.')
    expect(outputPolicy).toContain(
      'report changed scope, relevant paths, verification run, and remaining limits'
    )
    expect(prompt).not.toContain('Artifacts Specification')
    expect(prompt).not.toContain('Aesthetic Execution Protocol')
    expect(prompt).not.toContain('Markdown Syntax Constraints')
  })

  it('keeps the base prompt stable and within its tightened character budget', () => {
    const prompt = systemPrompt()

    expect(prompt.length).toBeLessThanOrEqual(2900)
    expect(prompt).not.toMatch(/\[P[01]\]/)
    expect(prompt).not.toMatch(/\p{Script=Han}/u)
    expect(prompt).not.toContain('Current Date:')
    expect(prompt).not.toContain('Workspace Path:')
  })

  it('keeps stable policy modules within their tightened character budgets', () => {
    const soul = buildSoulSystemPrompt()
    const emotion = buildEmotionSystemPrompt()
    const userInfo = buildUserInfoSystemPrompt()
    const skills = buildSkillsSystemPrompt('<skills_context>\n## Available Skills\n</skills_context>')
    const stableSubtotal = systemPrompt().length
      + soul.length
      + emotion.length
      + userInfo.length
      + skills.length

    expect(soul.length).toBeLessThanOrEqual(450)
    expect(emotion.length).toBeLessThanOrEqual(500)
    expect(userInfo.length).toBeLessThanOrEqual(350)
    expect(skills.length).toBeLessThanOrEqual(400)
    expect(stableSubtotal).toBeLessThanOrEqual(4500)
  })

  it('adds strict stateful tool fact preservation rules to compression prompt', () => {
    const prompt = buildCompressionPrompt({
      conversationText: '<tool name="plan"><result>{"status":"pending"}</result></tool>'
    })

    expect(prompt).toContain('Stateful tools include plan, todo, schedule, session_context')
    expect(prompt).toContain('Stateful tool results are source-of-truth records')
    expect(prompt).toContain('currentStepId')
    expect(prompt).toContain('failureReason')
    expect(prompt).toContain('dependsOn')
    expect(prompt).toContain('pending, todo, doing, in_progress, pending_review, and blocked')
    expect(prompt).toContain('tool result as the state source')
    expect(prompt).toContain('source message id')
    expect(prompt).toContain('record it as open work in Pending Tasks')
  })

  it('keeps the compression prompt instructions in English', () => {
    const prompt = buildCompressionPrompt({
      conversationText: '<user>Hello</user>'
    })

    expect(prompt).not.toMatch(/\p{Script=Han}/u)
    expect(prompt).toContain('Preservation priority:')
    expect(prompt).toContain('Identifier preservation rules:')
    expect(prompt).toContain('State fidelity rules:')
  })

  it('keeps skills policy compact and avoids duplicating tool schemas', () => {
    const prompt = buildSkillsSystemPrompt('<skills_context>\n## Available Skills\n</skills_context>')

    expect(prompt).toContain('Load a skill via `load_skill`')
    expect(prompt).toContain('active names and paths only')
    expect(prompt).toContain('reuse returned content')
    expect(prompt).not.toContain('run_skill_script')
    expect(prompt).not.toContain('full active skill documents')
  })
})
