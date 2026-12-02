import { describe, expect, it } from 'vitest'
import tools from '../definitions'
import { embeddedToolMetadata } from '../metadata'
import { mergeEmbeddedToolMetadata } from '../metadata-utils'
import type { ToolDefinition } from '../registry'

const INTERNAL_ONLY_TOOL_NAMES = ['list_allowed_directories']

describe('embeddedToolMetadata', () => {
  it('keeps tg_gateway_tool global with read-only status and controlled lifecycle actions', () => {
    expect(embeddedToolMetadata.tg_gateway_tool).toMatchObject({
      needChatUUID: false,
      capability: 'telegram',
      riskLevel: 'warning',
      mutatesWorkspace: false,
      subagent: 'deny',
      actionOverrides: { status: { riskLevel: 'none' } }
    })
  })

  it('stays aligned with public tool definitions', () => {
    const toolNames = (tools as ToolDefinition[]).map((tool) => tool.function.name).sort()
    const metadataNames = Object.keys(embeddedToolMetadata)
      .filter((toolName) => !INTERNAL_ONLY_TOOL_NAMES.includes(toolName))
      .sort()

    expect(metadataNames).toEqual(toolNames)
  })

  it('throws on duplicate tool names during merge', () => {
    expect(() =>
      mergeEmbeddedToolMetadata(
        {
          test_tool: {
            capability: 'memory',
            riskLevel: 'none',
            mutatesWorkspace: false,
            subagent: 'allow'
          }
        },
        {
          test_tool: {
            capability: 'memory',
            riskLevel: 'warning',
            mutatesWorkspace: false,
            subagent: 'deny'
          }
        }
      )
    ).toThrow('Duplicate embedded tool metadata: test_tool')
  })

  it('keeps wiki action metadata aligned with action-specific workspace policy', () => {
    const overrides = embeddedToolMetadata.wiki.actionOverrides

    expect(overrides?.list?.mutatesWorkspace).toBe(false)
    expect(overrides?.read?.mutatesWorkspace).toBe(false)
    expect(overrides?.search?.mutatesWorkspace).toBe(false)
    expect(overrides?.write).toMatchObject({
      capability: 'filesystem_write',
      riskLevel: 'warning',
      mutatesWorkspace: true
    })
    expect(overrides?.delete).toMatchObject({
      capability: 'filesystem_write',
      riskLevel: 'dangerous',
      mutatesWorkspace: true
    })
    expect(embeddedToolMetadata.wiki.subagent).toBe('deny')
  })

  it.each(['plan', 'schedule', 'todo'])('keeps %s on its resource-level policy', (name) => {
    expect(embeddedToolMetadata[name]).toEqual({
      capability: name,
      riskLevel: 'warning',
      mutatesWorkspace: false,
      subagent: 'deny'
    })
  })

  it.each([
    {
      name: 'session_context',
      capability: 'memory',
      riskLevel: 'none',
      actionRisks: { get: 'none', set: 'none' }
    },
    {
      name: 'soul',
      capability: 'soul',
      riskLevel: 'none',
      actionRisks: { get: 'none', edit: 'warning', reset: 'warning' }
    },
    {
      name: 'subagent',
      capability: 'subagent',
      riskLevel: 'warning',
      actionRisks: {
        spawn: 'warning',
        wait: 'none',
        cancel: 'none',
        inspect: 'none',
        list: 'none',
        send_message: 'none',
        followup_task: 'warning',
        resume: 'warning',
        interrupt: 'none'
      }
    },
    {
      name: 'user_info',
      capability: 'user_info',
      riskLevel: 'none',
      actionRisks: { get: 'none', set: 'warning' }
    }
  ])('keeps $name action metadata aligned with its risk policy', ({
    name, capability, riskLevel, actionRisks
  }) => {
    const actionOverrides = Object.fromEntries(Object.entries(actionRisks).map(([action, risk]) => [
      action, { capability, riskLevel: risk, mutatesWorkspace: false }
    ]))
    expect(embeddedToolMetadata[name]).toEqual({
      capability,
      riskLevel,
      mutatesWorkspace: false,
      subagent: 'deny',
      actionOverrides
    })
  })

  it('keeps ask_user_question on the main agent surface', () => {
    expect(embeddedToolMetadata.ask_user_question).toMatchObject({
      capability: 'chat',
      riskLevel: 'none',
      mutatesWorkspace: false,
      subagent: 'deny'
    })
  })
})
