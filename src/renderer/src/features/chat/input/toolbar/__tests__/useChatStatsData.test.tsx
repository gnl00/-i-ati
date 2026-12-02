// @vitest-environment happy-dom

import type { ChatContextUsage } from '@shared/chat/contextUsage'
import { act } from 'react'
import type React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const persistenceMocks = vi.hoisted(() => ({
  getChatSkills: vi.fn(),
  getCompressedSummariesByChatId: vi.fn(),
  getChatContextUsage: vi.fn()
}))

vi.mock('@renderer/infrastructure/persistence/ChatSkillRepository', () => ({
  getChatSkills: persistenceMocks.getChatSkills
}))

vi.mock('@renderer/infrastructure/persistence/CompressedSummaryRepository', () => ({
  getCompressedSummariesByChatId: persistenceMocks.getCompressedSummariesByChatId
}))

vi.mock('@renderer/infrastructure/persistence/ChatContextUsageRepository', () => ({
  getChatContextUsage: persistenceMocks.getChatContextUsage
}))

import { useChatContextUsage, useChatStatsData } from '../useChatStatsData'

type Snapshot = ReturnType<typeof useChatStatsData>

function Probe({
  chatId,
  revision,
  skillsRevision = 0,
  onSnapshot
}: {
  chatId: number | null
  revision: number
  skillsRevision?: number
  onSnapshot: (snapshot: Snapshot) => void
}): React.JSX.Element | null {
  onSnapshot(useChatStatsData(chatId, revision, skillsRevision))
  return null
}

describe('useChatStatsData', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    persistenceMocks.getChatSkills.mockReset()
    persistenceMocks.getCompressedSummariesByChatId.mockReset()
    persistenceMocks.getChatContextUsage.mockReset()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('reloads active summary coverage after completion invalidation', async () => {
    const snapshots: Snapshot[] = []
    persistenceMocks.getChatSkills.mockResolvedValue(['review'])
    persistenceMocks.getCompressedSummariesByChatId
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 9,
        status: 'active',
        messageIds: [1, 2]
      }])
      .mockRejectedValueOnce(new Error('database unavailable'))

    await act(async () => {
      root.render(<Probe chatId={1} revision={0} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    expect(snapshots.at(-1)?.activeCompressedMessageIds.size).toBe(0)

    await act(async () => {
      root.render(<Probe chatId={1} revision={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    expect(persistenceMocks.getCompressedSummariesByChatId).toHaveBeenCalledTimes(2)
    expect(persistenceMocks.getChatSkills).toHaveBeenCalledTimes(1)
    expect(snapshots.at(-1)?.activeCompressedMessageIds).toEqual(new Set([1, 2]))
    expect(snapshots.at(-1)?.compressionCount).toBe(1)

    await act(async () => {
      root.render(<Probe chatId={1} revision={2} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    expect(snapshots.at(-1)?.activeCompressedMessageIds).toEqual(new Set([1, 2]))
    expect(snapshots.at(-1)?.compressionCount).toBe(1)
    expect(persistenceMocks.getChatSkills).toHaveBeenCalledTimes(1)
  })

  it('publishes a summary snapshot while the skills query is still pending', async () => {
    const snapshots: Snapshot[] = []
    persistenceMocks.getChatSkills.mockReturnValue(new Promise<string[]>(() => undefined))
    persistenceMocks.getCompressedSummariesByChatId.mockResolvedValue([{
      id: 7,
      status: 'active',
      messageIds: [70]
    }])

    await act(async () => {
      root.render(<Probe chatId={7} revision={0} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    expect(snapshots.at(-1)?.hasSnapshot).toBe(true)
    expect(snapshots.at(-1)?.activeCompressedMessageIds).toEqual(new Set([70]))
    expect(snapshots.at(-1)?.activeSkills).toEqual([])
  })

  it('reloads skills in the same chat and ignores a response from an older revision', async () => {
    const snapshots: Snapshot[] = []
    let resolveOlderSkills: (value: string[]) => void = () => undefined
    persistenceMocks.getChatSkills
      .mockReturnValueOnce(new Promise<string[]>(resolve => { resolveOlderSkills = resolve }))
      .mockResolvedValueOnce(['pdf'])
    persistenceMocks.getCompressedSummariesByChatId.mockResolvedValue([])

    await act(async () => {
      root.render(<Probe chatId={1} revision={0} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    await act(async () => {
      root.render(<Probe chatId={1} revision={0} skillsRevision={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    expect(snapshots.at(-1)?.activeSkills).toEqual(['pdf'])
    expect(persistenceMocks.getChatSkills).toHaveBeenCalledTimes(2)
    expect(persistenceMocks.getCompressedSummariesByChatId).toHaveBeenCalledTimes(1)

    await act(async () => resolveOlderSkills(['outdated']))
    expect(snapshots.at(-1)?.activeSkills).toEqual(['pdf'])
  })

  it('ignores a late persistence response from the previous chat', async () => {
    const snapshots: Snapshot[] = []
    let resolveFirstSummaries: (value: CompressedSummaryEntity[]) => void = () => undefined
    let resolveFirstSkills: (value: string[]) => void = () => undefined
    const firstSummaries = new Promise<CompressedSummaryEntity[]>(resolve => {
      resolveFirstSummaries = resolve
    })

    persistenceMocks.getChatSkills
      .mockReturnValueOnce(new Promise<string[]>(resolve => { resolveFirstSkills = resolve }))
      .mockResolvedValueOnce(['chat-2-skill'])
    persistenceMocks.getCompressedSummariesByChatId
      .mockReturnValueOnce(firstSummaries)
      .mockResolvedValueOnce([{
        id: 2,
        status: 'active',
        messageIds: [22]
      }])

    await act(async () => {
      root.render(<Probe chatId={1} revision={0} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    await act(async () => {
      root.render(<Probe chatId={2} revision={0} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    resolveFirstSummaries([{
      id: 1,
      status: 'active',
      messageIds: [11]
    }] as CompressedSummaryEntity[])
    await act(async () => {
      resolveFirstSkills(['chat-1-skill'])
      await Promise.resolve()
    })

    expect(snapshots.at(-1)?.chatId).toBe(2)
    expect(snapshots.at(-1)?.activeSkills).toEqual(['chat-2-skill'])
    expect(snapshots.at(-1)?.activeCompressedMessageIds).toEqual(new Set([22]))
  })
})

type ContextUsageSnapshot = ReturnType<typeof useChatContextUsage>

function ContextUsageProbe({
  chatId,
  modelId = 'model-1',
  accountId = 'account-1',
  revision = 0,
  refreshKey = 0,
  enabled = true,
  onSnapshot
}: {
  chatId: number | null
  modelId?: string
  accountId?: string
  revision?: number
  refreshKey?: number
  enabled?: boolean
  onSnapshot: (snapshot: ContextUsageSnapshot) => void
}): React.JSX.Element | null {
  onSnapshot(useChatContextUsage({
    chatId,
    accountId,
    modelId,
    compressionSummaryRevision: revision,
    refreshKey,
    enabled
  }))
  return null
}

describe('useChatContextUsage', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    persistenceMocks.getChatContextUsage.mockReset()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('loads the measured usage for the active chat and model', async () => {
    const snapshots: ContextUsageSnapshot[] = []
    persistenceMocks.getChatContextUsage.mockResolvedValue({
      usedTokenCount: 74000,
      contextWindowTokens: 200000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 140000
    })

    await act(async () => {
      root.render(<ContextUsageProbe chatId={3} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    expect(persistenceMocks.getChatContextUsage).toHaveBeenCalledWith({
      chatId: 3,
      modelId: 'model-1',
      accountId: 'account-1'
    })
    expect(snapshots.at(-1)?.usage).toEqual({
      usedTokenCount: 74000,
      contextWindowTokens: 200000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 140000
    })
  })

  it('refetches when the active summary revision or the refresh key changes', async () => {
    const snapshots: ContextUsageSnapshot[] = []
    persistenceMocks.getChatContextUsage.mockResolvedValue({
      usedTokenCount: 100,
      contextWindowTokens: 1000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 700
    })

    await act(async () => {
      root.render(<ContextUsageProbe chatId={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    expect(persistenceMocks.getChatContextUsage).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(<ContextUsageProbe chatId={1} revision={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    expect(persistenceMocks.getChatContextUsage).toHaveBeenCalledTimes(2)

    await act(async () => {
      root.render(<ContextUsageProbe chatId={1} revision={1} refreshKey={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    expect(persistenceMocks.getChatContextUsage).toHaveBeenCalledTimes(3)
  })

  it('does not refetch while a run is streaming', async () => {
    const snapshots: ContextUsageSnapshot[] = []
    persistenceMocks.getChatContextUsage.mockResolvedValue({
      usedTokenCount: 100,
      contextWindowTokens: 1000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 700
    })

    await act(async () => {
      root.render(<ContextUsageProbe chatId={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    await act(async () => {
      root.render(<ContextUsageProbe chatId={1} refreshKey={1} enabled={false} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    expect(persistenceMocks.getChatContextUsage).toHaveBeenCalledTimes(1)
    expect(snapshots.at(-1)?.usage?.usedTokenCount).toBe(100)
  })

  it('drops the measurement when the chat changes and ignores a late response', async () => {
    const snapshots: ContextUsageSnapshot[] = []
    let resolveFirst: (value: ChatContextUsage) => void = () => undefined
    persistenceMocks.getChatContextUsage
      .mockReturnValueOnce(new Promise<ChatContextUsage>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({
        usedTokenCount: 42,
        contextWindowTokens: 1000,
        triggerTokenRatio: 0.7,
        thresholdTokenCount: 700
      })

    await act(async () => {
      root.render(<ContextUsageProbe chatId={1} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })
    await act(async () => {
      root.render(<ContextUsageProbe chatId={2} onSnapshot={snapshot => snapshots.push(snapshot)} />)
    })

    resolveFirst({
      usedTokenCount: 999,
      contextWindowTokens: 1000,
      triggerTokenRatio: 0.7,
      thresholdTokenCount: 700
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(snapshots.at(-1)?.usage?.usedTokenCount).toBe(42)
  })
})
