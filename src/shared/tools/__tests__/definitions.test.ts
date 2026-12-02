import { describe, expect, it } from 'vitest'
import tools from '../definitions'
import {
  TOOL_CALL_REASON_PARAMETER_NAME,
  mergeToolDefinitions,
  withToolCallReasonDefinition
} from '../definitions-utils'
import type { ToolDefinition } from '../registry'

describe('tool definitions', () => {
  it('keeps the complete embedded catalog within its description budget', () => {
    const catalog = tools.map(tool => ({ ...tool.function, source: 'embedded' }))

    expect(JSON.stringify(catalog).length).toBeLessThanOrEqual(56_000)
  })

  it('requires file versions for guarded writes and literal batch edits', () => {
    const definitions = tools as ToolDefinition[]
    const read = definitions.find(tool => tool.function.name === 'read')!.function.parameters
    const write = definitions.find(tool => tool.function.name === 'write')!.function.parameters
    const edit = definitions.find(tool => tool.function.name === 'edit')!.function.parameters

    expect(read.properties).not.toHaveProperty('encoding')
    expect(write.properties).not.toHaveProperty('encoding')
    expect(write.required).toContain('expected_version')
    expect(write.properties.expected_version.type).toEqual(['string', 'null'])
    expect(edit.required).toEqual(expect.arrayContaining(['file_path', 'expected_version', 'edits']))
    expect(edit.properties.edits).toMatchObject({
      type: 'array',
      minItems: 1,
      items: { required: ['search', 'replace'], additionalProperties: false }
    })
    for (const parameter of ['search', 'replace', 'regex', 'all', 'expected_replacements', 'start_line', 'end_line']) {
      expect(edit.properties).not.toHaveProperty(parameter)
    }
  })

  it('exposes tg_gateway_tool with the required lifecycle action and shared reason', () => {
    const tool = (tools as ToolDefinition[]).find(tool => tool.function.name === 'tg_gateway_tool')
    expect(tool?.function.parameters.required).toEqual(['action', TOOL_CALL_REASON_PARAMETER_NAME])
    expect(tool?.function.parameters.additionalProperties).toBe(false)
    expect(tool?.function.parameters.properties.action).toEqual(
      expect.objectContaining({ type: 'string', enum: ['start', 'stop', 'status'] })
    )
    expect(tool?.function.parameters.properties).not.toHaveProperty('chat_uuid')
  })

  it('exposes image_show with exclusive file/URL input and an optional caption', () => {
    const tool = (tools as ToolDefinition[]).find(tool => tool.function.name === 'image_show')
    expect(tool?.function.parameters.oneOf).toEqual([
      { required: ['file'], not: { required: ['url'] } },
      { required: ['url'], not: { required: ['file'] } }
    ])
    expect(tool?.function.parameters.properties.caption.maxLength).toBe(1024)
    expect(tool?.function.parameters.additionalProperties).toBe(false)
  })

  it('exposes one flat wiki definition with a required action enum', () => {
    const wiki = (tools as ToolDefinition[]).find(tool => tool.function.name === 'wiki')
    const wikiNames = (tools as ToolDefinition[])
      .map(tool => tool.function.name)
      .filter(name => name === 'wiki' || name.startsWith('wiki_'))
      .sort()

    expect(wikiNames).toEqual(['wiki'])
    expect(wiki?.function.parameters.required).toContain('action')
    expect(wiki?.function.parameters.properties.action).toEqual(expect.objectContaining({
      type: 'string',
      enum: ['list', 'read', 'write', 'delete', 'search']
    }))
  })

  it.each([
    {
      name: 'plan',
      actions: ['create', 'update', 'update_status', 'get_by_id', 'get_current_chat', 'delete', 'step_upsert'],
      fields: ['goal', 'steps', 'plan', 'id', 'status', 'stepId', 'stepStatus', 'planId', 'step']
    },
    {
      name: 'schedule',
      actions: ['create', 'list', 'cancel', 'update'],
      fields: ['id', 'goal', 'run_at', 'cron_expression', 'timezone', 'plan_id', 'payload', 'max_attempts']
    },
    {
      name: 'session_context',
      actions: ['get', 'set'],
      fields: ['content']
    },
    {
      name: 'soul',
      actions: ['get', 'edit', 'reset'],
      fields: ['content', 'reason', 'confirm']
    },
    {
      name: 'subagent',
      actions: ['spawn', 'wait', 'cancel', 'inspect', 'list', 'send_message', 'followup_task', 'resume', 'interrupt'],
      fields: ['task', 'role', 'context_mode', 'files', 'background', 'subagent_id', 'timeout_seconds']
    },
    {
      name: 'todo',
      actions: ['add', 'list', 'update', 'delete'],
      fields: ['id', 'title', 'notes', 'status', 'priority', 'tags', 'scope', 'tag', 'limit']
    },
    {
      name: 'user_info',
      actions: ['get', 'set'],
      fields: ['name', 'preferredAddress', 'basicInfo', 'preferences']
    }
  ])('exposes one flat $name definition with a required action enum', ({ name, actions, fields }) => {
    const definitions = tools.filter(tool => (
      tool.function.name === name || tool.function.name.startsWith(`${name}_`)
    ))

    expect(definitions.map(tool => tool.function.name)).toEqual([name])
    const { parameters } = definitions[0].function
    expect(parameters.required).toEqual(['action', TOOL_CALL_REASON_PARAMETER_NAME])
    expect(parameters.properties.action).toMatchObject({ type: 'string', enum: actions })
    for (const field of fields) {
      expect(parameters.properties[field]).toEqual(expect.any(Object))
    }
  })

  it('requires tool_call_reason on all embedded tool definitions', () => {
    for (const tool of tools as ToolDefinition[]) {
      expect(tool.function.parameters.properties[TOOL_CALL_REASON_PARAMETER_NAME]).toEqual(expect.objectContaining({
        type: 'string',
        description: expect.stringContaining("user's language")
      }))
      expect(tool.function.parameters.properties[TOOL_CALL_REASON_PARAMETER_NAME].description)
        .toMatch(/One sentence: why this tool now and its observable outcome/)
      expect(tool.function.parameters.required).toContain(TOOL_CALL_REASON_PARAMETER_NAME)
    }
  })

  it('retains operational boundaries that parameter types cannot express', () => {
    const definition = (name: string): ToolDefinition['function'] =>
      tools.find(tool => tool.function.name === name)!.function

    expect(definition('memory_retrieval').parameters.properties.query.description).toContain('English')
    expect(definition('memory_save').parameters.properties.context_en.description)
      .toContain('required even when the original is English')
    expect(definition('exec').parameters.properties.cwd.description).toContain('explicit user approval')
    expect(definition('exec').parameters.properties.env.description).toContain('explicit user approval')
    expect(definition('read').description).toContain('next_start_line/next_start_column')
    expect(definition('edit').description).toContain('blocks must not overlap')
    expect(definition('write').parameters.properties.expected_version.description)
      .toContain('Null requires a missing file')
    expect(definition('schedule').description).toContain('empty chat')
    expect(definition('schedule').parameters.properties.payload.description).toContain('No source history')
    expect(definition('telegram_send_message').description)
      .toContain('do not resend for deliveryRecorded/deliveryComplete=false')
    expect(definition('computer_use').description).toContain('require a screenshot-backed snapshot')
    const command = definition('run_skill_script').parameters.properties.command.description
    expect(command).toContain('explicit interpreter')
    expect(command).toContain('"$SKILL_SCRIPT"')
    expect(command).toContain('"%SKILL_SCRIPT%"')
  })

  it('defines ask_user_question as a bounded recommendation-backed interaction', () => {
    const definition = (tools as ToolDefinition[])
      .find(tool => tool.function.name === 'ask_user_question')

    expect(definition?.function.parameters.properties.questions).toEqual(expect.objectContaining({
      type: 'array',
      minItems: 1,
      maxItems: 3
    }))
    expect(definition?.function.parameters.properties.timeout_seconds).toEqual(expect.objectContaining({
      minimum: 60,
      maximum: 300
    }))
  })

  it('adds tool_call_reason without dropping existing strict schema settings', () => {
    const tool = withToolCallReasonDefinition({
      type: 'function',
      function: {
        name: 'strict_tool',
        description: 'test',
        parameters: {
          type: 'object',
          properties: {
            value: { type: 'string' }
          },
          required: ['value'],
          additionalProperties: false
        }
      }
    })

    expect(tool.function.parameters).toEqual(expect.objectContaining({
      additionalProperties: false,
      required: ['value', TOOL_CALL_REASON_PARAMETER_NAME]
    }))
    expect(tool.function.parameters.properties.value).toEqual({ type: 'string' })
  })

  it('throws on duplicate tool names during merge', () => {
    expect(() =>
      mergeToolDefinitions(
        [
          {
            type: 'function',
            function: {
              name: 'test_tool',
              description: 'test',
              parameters: { type: 'object', properties: {}, required: [] }
            }
          }
        ],
        [
          {
            type: 'function',
            function: {
              name: 'test_tool',
              description: 'test duplicate',
              parameters: { type: 'object', properties: {}, required: [] }
            }
          }
        ]
      )
    ).toThrow('Duplicate tool definition: test_tool')
  })

  it('supports top-level vision image arrays without requiring nested images', () => {
    const tool = (tools as ToolDefinition[])
      .find(candidate => candidate.function.name === 'image_analyze')

    expect(tool).toBeDefined()
    expect(tool?.function.parameters.properties.image_refs).toEqual(expect.objectContaining({
      type: 'array'
    }))
    expect(tool?.function.parameters.properties.urls).toEqual(expect.objectContaining({
      type: 'array'
    }))
    expect(tool?.function.parameters.properties.raw_data).toEqual(expect.objectContaining({
      type: 'array'
    }))
    expect(tool?.function.parameters.properties.files).toEqual(expect.objectContaining({
      type: 'array'
    }))
    expect(tool?.function.parameters.properties.images.items.properties.file).toEqual(expect.objectContaining({
      type: 'string'
    }))
    expect(tool?.function.parameters.properties.timeout_seconds).toEqual(expect.objectContaining({
      type: 'number',
      minimum: 5,
      maximum: 120
    }))
    expect(tool?.function.parameters.required).toContain('prompt')
    expect(tool?.function.parameters.required).not.toContain('images')
    expect(tool?.function.parameters.additionalProperties).toBe(false)
  })

  it('exposes image_generate with prompt and the shared call reason required', () => {
    const tool = (tools as ToolDefinition[]).find(item => item.function.name === 'image_generate')
    expect(tool?.function.parameters.required).toEqual(expect.arrayContaining(['prompt', 'tool_call_reason']))
    expect(Object.keys(tool?.function.parameters.properties)).toEqual(['prompt', 'caption', 'tool_call_reason'])
    expect(tool?.function.parameters.additionalProperties).toBe(false)
  })

})
