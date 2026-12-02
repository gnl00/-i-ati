import { describe, expect, it } from 'vitest'
import {
  buildChatStatsModel,
  formatCompactTokenCount,
  formatProgressPercent,
  type ChatStatsModel
} from '../chatStatsModel'

function message(
  id: number,
  tokens: number,
  role: MessageEntity['body']['role'] = 'assistant',
  segments: MessageSegment[] = []
): MessageEntity {
  return {
    id,
    tokens,
    body: {
      role,
      content: '',
      segments
    }
  }
}

function build(
  messages: MessageEntity[],
  overrides: Partial<Parameters<typeof buildChatStatsModel>[0]> = {}
): ChatStatsModel {
  return buildChatStatsModel({
    messages,
    contextUsedTokens: 699,
    contextWindowTokens: 1000,
    triggerTokenRatio: 0.7,
    autoCompactEnabled: true,
    compressionPending: false,
    ...overrides
  })
}

describe('buildChatStatsModel', () => {
  it('measures progress from the reported context usage instead of summed message tokens', () => {
    const stats = build([message(1, 50000), message(2, 50000)], { contextUsedTokens: 699 })

    expect(stats.runTokens).toBe(100000)
    expect(stats.thresholdTokens).toBe(700)
    expect(stats.progressToCompact).toBeCloseTo(699 / 700)
    expect(formatProgressPercent(stats.progressToCompact)).toBe('99.9%')
    expect(stats.status).toBe('enabled')
  })

  it('does not inflate context occupancy from cumulative run usage', () => {
    const stats = build([message(1, 723000)], {
      contextUsedTokens: 74000,
      contextWindowTokens: 200000
    })

    expect(stats.runTokens).toBe(723000)
    expect(stats.contextUsedTokens).toBe(74000)
    expect(stats.thresholdTokens).toBe(140000)
    expect(stats.progressToCompact).toBeCloseTo(74000 / 140000)
    expect(formatProgressPercent(stats.progressToCompact)).toBe('52.9%')
    expect(formatCompactTokenCount(stats.contextUsedTokens ?? 0)).toBe('74K')
  })

  it('caps the progress rail at the trigger threshold', () => {
    const stats = build([message(1, 700)], { contextUsedTokens: 700 })

    expect(stats.progressToCompact).toBe(1)
    expect(formatProgressPercent(stats.progressToCompact)).toBe('100%')
  })

  it('reports no progress when no context measurement is available', () => {
    const stats = build([message(1, 699)], { contextUsedTokens: undefined })

    expect(stats.contextUsedTokens).toBeUndefined()
    expect(stats.progressToCompact).toBeUndefined()
    expect(stats.thresholdTokens).toBe(700)
    expect(formatProgressPercent(stats.progressToCompact)).toBe('—')
  })

  it('keeps run tokens separate and ignores invalid token values', () => {
    const stats = build([
      message(1, 400),
      message(2, 200),
      message(3, Number.NaN),
      message(4, -20),
      { ...message(5, 100), id: undefined }
    ])

    expect(stats.runTokens).toBe(700)
    expect(stats.contextUsedTokens).toBe(699)
  })

  it('reports context availability and runtime auto-compact states', () => {
    expect(build([message(1, 10)], {
      contextWindowTokens: undefined
    }).status).toBe('context-unavailable')

    expect(build([message(1, 10)], {
      autoCompactEnabled: false
    }).status).toBe('disabled')

    expect(build([message(1, 700)], {
      compressionPending: true
    }).status).toBe('compacting')
  })

  it('counts tool calls and results independently', () => {
    const toolCall = {
      type: 'toolCall',
      segmentId: 'tool-1',
      name: 'search',
      content: {
        toolName: 'search',
        args: {},
        status: 'completed'
      }
    } as ToolCallSegment
    const stats = build([
      message(1, 10, 'assistant', [toolCall]),
      message(2, 5, 'tool')
    ])

    expect(stats.toolCallCount).toBe(1)
    expect(stats.toolResultCount).toBe(1)
  })
})

describe('chat statistics formatting', () => {
  it('preserves compact tokens and progress rounding across repeated calls', () => {
    for (let index = 0; index < 20; index += 1) {
      expect(formatCompactTokenCount(1234)).toBe('1.2K')
      expect(formatCompactTokenCount(1000000)).toBe('1M')
      expect(formatCompactTokenCount(0)).toBe('0')
      expect(formatProgressPercent(0.999)).toBe('99.9%')
      expect(formatProgressPercent(0)).toBe('0%')
      expect(formatProgressPercent(undefined)).toBe('—')
    }
  })
})
