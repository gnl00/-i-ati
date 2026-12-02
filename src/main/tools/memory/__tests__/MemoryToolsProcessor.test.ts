import { beforeEach, describe, expect, it, vi } from 'vitest'
import MemoryService from '@main/services/memory/MemoryService'
import { processMemoryRetrieval, processMemorySave, processMemoryUpdate } from '../MemoryToolsProcessor'

vi.mock('@main/services/memory/MemoryService', () => ({
  default: {
    addMemory: vi.fn(),
    searchMemories: vi.fn(),
    updateMemory: vi.fn()
  }
}))

const addMemory = vi.mocked(MemoryService.addMemory)
const searchMemories = vi.mocked(MemoryService.searchMemories)
const updateMemory = vi.mocked(MemoryService.updateMemory)

const entry = {
  id: 'memory-1',
  chatId: 999,
  messageId: 1,
  role: 'system' as const,
  context_origin: '用户偏好 TypeScript',
  context_en: 'User prefers TypeScript',
  timestamp: 1,
  embedding: [0.1],
  metadata: { category: 'preference', importance: 'high' as const, tags: ['language'] }
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('MemoryToolsProcessor', () => {
  it.each([
    { name: 'with metadata', metadata: entry.metadata },
    { name: 'without metadata', metadata: undefined }
  ])('saves a memory $name', async ({ metadata }) => {
    addMemory.mockResolvedValueOnce(entry)
    const args = {
      chatId: entry.chatId,
      context_origin: entry.context_origin,
      context_en: entry.context_en,
      metadata
    }

    await expect(processMemorySave(args)).resolves.toEqual({
      success: true,
      memoryId: entry.id,
      message: 'Memory saved successfully.'
    })
    expect(addMemory).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...args,
      role: 'system'
    }))
  })

  it('forwards retrieval options including a zero threshold and returns the model-facing fields', async () => {
    searchMemories.mockResolvedValueOnce([{ entry, similarity: 0.85, rank: 1 }])

    const response = await processMemoryRetrieval({
      query: 'TypeScript',
      chatId: entry.chatId,
      topK: 2,
      threshold: 0
    })

    expect(searchMemories).toHaveBeenCalledExactlyOnceWith('TypeScript', {
      chatId: entry.chatId,
      topK: 2,
      threshold: 0
    })
    expect(response).toEqual({
      success: true,
      count: 1,
      memories: [{
        id: entry.id,
        context_origin: entry.context_origin,
        context_en: entry.context_en,
        role: entry.role,
        similarity: 0.85,
        timestamp: entry.timestamp,
        metadata: entry.metadata
      }],
      message: 'Found 1 relevant memories.'
    })
  })

  it('reports an empty result when the service finds no matches', async () => {
    searchMemories.mockResolvedValueOnce([])

    await expect(processMemoryRetrieval({ query: 'unrelated' })).resolves.toEqual({
      success: true,
      count: 0,
      memories: [],
      message: 'No relevant memories found for the query.'
    })
  })

  it('updates an existing memory', async () => {
    const { id } = entry
    const updates = { context_en: 'User prefers TypeScript and React' }
    updateMemory.mockResolvedValueOnce({ ...entry, ...updates })

    await expect(processMemoryUpdate({ id, ...updates })).resolves.toMatchObject({
      success: true,
      memoryId: id
    })
    expect(updateMemory).toHaveBeenCalledExactlyOnceWith(id, expect.objectContaining(updates))
  })

  it('reports a missing memory when an update finds no record', async () => {
    updateMemory.mockResolvedValueOnce(null)

    await expect(processMemoryUpdate({ id: 'missing', context_origin: 'Updated' })).resolves.toEqual({
      success: false,
      message: 'Memory not found.'
    })
  })
})
