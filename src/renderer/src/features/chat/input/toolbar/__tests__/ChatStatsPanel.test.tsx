// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chatState = vi.hoisted(() => ({
  messages: [{
    id: 1,
    tokens: 699,
    body: {
      role: 'assistant',
      content: '',
      segments: []
    }
  }],
  currentChatId: 1,
  currentChatUuid: 'chat-1',
  selectedModelRef: {
    accountId: 'account-1',
    modelId: 'model-1'
  },
  postRunJobs: {
    compression: 'idle'
  },
  compressionSummaryRevisionByChatUuid: {
    'chat-1': 0
  },
  chatSkillsRevisionByChatUuid: {
    'chat-1': 0
  },
  runPhase: 'idle'
}))

const usageState = vi.hoisted(() => ({
  usage: {
    usedTokenCount: 699,
    contextWindowTokens: 1000,
    triggerTokenRatio: 0.7,
    thresholdTokenCount: 700
  } as {
    usedTokenCount: number
    contextWindowTokens?: number
    triggerTokenRatio: number
    thresholdTokenCount?: number
  } | undefined
}))

const configState = vi.hoisted(() => ({
  appConfig: {
    compression: {
      enabled: true,
      autoCompress: true,
      triggerTokenRatio: 0.7
    }
  },
  mainModel: undefined,
  providersRevision: 0,
  resolveModelRef: vi.fn(() => ({
    model: {
      id: 'model-1',
      contextWindowTokens: 1000
    }
  }))
}))

vi.mock('@renderer/features/chat/state/chatStore', () => ({
  useChatStore: (selector: (state: typeof chatState) => unknown): unknown => selector(chatState)
}))

vi.mock('@renderer/infrastructure/config/appConfig', () => ({
  useAppConfigStore: (selector: (state: typeof configState) => unknown): unknown => selector(configState)
}))

vi.mock('../useChatStatsData', () => ({
  useChatStatsData: (): {
    chatId: number
    activeSkills: string[]
    compressionCount: number
    activeCompressedMessageIds: Set<number>
    loading: boolean
    hasSnapshot: boolean
  } => ({
    chatId: 1,
    activeSkills: ['frontend-design'],
    compressionCount: 3,
    activeCompressedMessageIds: new Set<number>(),
    loading: false,
    hasSnapshot: true
  }),
  useChatContextUsage: (): { usage: typeof usageState.usage; loading: boolean } => ({
    usage: usageState.usage,
    loading: false
  })
}))

import ChatStatsPanel from '../ChatStatsPanel'

describe('ChatStatsPanel', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('renders a flat threshold instrument and full-width activity definitions', async () => {
    await act(async () => {
      root.render(<ChatStatsPanel variant="inline" />)
    })

    const progress = container.querySelector('[role="progressbar"]')
    expect(progress?.getAttribute('aria-valuenow')).toBe('99.9')
    expect(progress?.getAttribute('aria-label')).toBe('Progress to automatic compaction')
    expect(container.querySelector('[aria-label="99.9% to compact"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Automatic compaction: Enabled"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="0 tool calls, 0 tool results"]')).not.toBeNull()
    expect(container.textContent).toContain('699')
    expect(container.textContent).toContain('700')
    expect(container.textContent).toContain('Model window 1K')
    expect(container.textContent).toContain('Trigger at 70%')
    expect(container.textContent).not.toContain('3 compressions')
    expect(container.textContent).not.toContain('Unknown context')

    const terms = Array.from(container.querySelectorAll('dt')).map(term => term.textContent)
    expect(terms).toEqual(['Run tokens', 'Tools', 'Skills'])
    expect(container.querySelectorAll('section')).toHaveLength(2)
    expect(container.querySelector('article')).toBeNull()
  })

  it.each<[string, boolean, string, number | undefined, string]>([
    ['disabled', false, 'idle', 1000, 'Disabled'],
    ['pending', true, 'pending', 1000, 'Compacting'],
    ['missing context', true, 'idle', undefined, 'Unknown context']
  ])('shows the %s compaction state', async (_name, enabled, compression, window, label) => {
    const previousEnabled = configState.appConfig.compression.autoCompress
    const previousCompression = chatState.postRunJobs.compression
    const previousUsage = usageState.usage
    configState.appConfig.compression.autoCompress = enabled
    chatState.postRunJobs.compression = compression
    configState.resolveModelRef.mockReturnValue({ model: { id: 'model-1', contextWindowTokens: window } } as never)
    usageState.usage = window === undefined
      ? {
        usedTokenCount: 699,
        contextWindowTokens: undefined,
        triggerTokenRatio: 0.7,
        thresholdTokenCount: undefined
      }
      : previousUsage
    try {
      await act(async () => root.render(<ChatStatsPanel variant="inline" />))
      expect(container.querySelector(`[aria-label="Automatic compaction: ${label}"]`)).not.toBeNull()
      if (!enabled) {
        expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-disabled')).toBe('true')
      }
      if (window === undefined) {
        expect(container.querySelector('[role="progressbar"]')?.hasAttribute('aria-valuenow')).toBe(false)
        expect(container.textContent).not.toContain('Set a context window')
        expect(container.textContent).not.toContain('Model window')
      }
    } finally {
      configState.appConfig.compression.autoCompress = previousEnabled
      chatState.postRunJobs.compression = previousCompression
      usageState.usage = previousUsage
      configState.resolveModelRef.mockReturnValue({ model: { id: 'model-1', contextWindowTokens: 1000 } })
    }
  })

  it('shows a dash until the context measurement arrives', async () => {
    const previousUsage = usageState.usage
    usageState.usage = undefined
    try {
      await act(async () => root.render(<ChatStatsPanel variant="inline" />))

      expect(container.querySelector('[aria-label="Compaction progress unavailable"]')).not.toBeNull()
      expect(container.querySelector('[role="progressbar"]')?.hasAttribute('aria-valuenow')).toBe(false)
      expect(container.textContent).toContain('—')
      expect(container.textContent).toContain('Run tokens')
      expect(container.textContent).not.toContain('99.9%')
    } finally {
      usageState.usage = previousUsage
    }
  })

  it('labels the popover entry as the chat overview', async () => {
    await act(async () => {
      root.render(<ChatStatsPanel />)
    })

    expect(container.querySelector('[aria-label="Open chat overview"]')).not.toBeNull()
  })
})
