import { describe, expect, it, vi } from 'vitest'
import { resolveAdapterForRequest } from '..'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp'),
    isReady: vi.fn(() => false)
  },
  shell: {
    openExternal: vi.fn()
  },
  BrowserWindow: vi.fn(),
  session: {},
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn()
  }
}))

vi.mock('@main/main-window', () => ({
  mainWindow: null,
  createWindow: vi.fn(),
  getWinPosition: vi.fn(),
  setWinPosition: vi.fn(),
  windowsClose: vi.fn(),
  windowsMaximize: vi.fn(),
  windowsMinimize: vi.fn()
}))

describe('request adapter resolution', () => {
  it.each([
    'openai-chat-compatible-adapter',
    'openai-responses-compatible-adapter',
    'claude-compatible-adapter',
    'google-gemini-compatible-adapter',
    'openai-image-compatible-adapter'
  ])('allocates a request-local adapter for %s', async (pluginId) => {
    const first = await resolveAdapterForRequest(pluginId)
    const second = await resolveAdapterForRequest(pluginId)
    expect(first.providerType).toBe(second.providerType)
    expect(first).not.toBe(second)
  })

  it('keeps a complete tool response paired with its own Claude request', async () => {
    const responses = await Promise.all(['first', 'second'].map(async label => {
      const adapter = await resolveAdapterForRequest('claude-compatible-adapter')
      const events = [
        { type: 'message_start', message: { id: label, model: label } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: label, name: 'example' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ label }) } },
        { type: 'content_block_stop', index: 0 }
      ]
      const reader = new ReadableStream<string>({
        start(controller): void {
          for (const event of events) controller.enqueue(`data: ${JSON.stringify(event)}\n\n`)
          controller.close()
        }
      }).getReader()
      const calls: Array<{ id: string; model: string; arguments: string }> = []
      for await (const response of adapter.transformStreamResponse(reader)) {
        for (const tool of response.toolCalls ?? []) {
          calls.push({ id: tool.id, model: response.model, arguments: tool.function.arguments })
        }
      }
      return calls
    }))
    expect(responses).toEqual(['first', 'second'].map(label => [
      { id: label, model: label, arguments: JSON.stringify({ label }) }
    ]))
  })

  it('rejects external adapter plugin ids', async () => {
    await expect(resolveAdapterForRequest('gemini-compatible-adapter')).rejects.toThrow(
      'No built-in adapter found for plugin id: gemini-compatible-adapter'
    )
  })
})
