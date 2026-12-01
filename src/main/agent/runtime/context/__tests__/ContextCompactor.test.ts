import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compactContext } from '../ContextCompactor'
import { RequestTokenizer } from '../RequestTokenizer'
const { send, prepare } = vi.hoisted(() => ({
  send: vi.fn(),
  prepare: vi.fn()
}))
vi.mock('@main/request', () => ({
  sendPreparedUnifiedRequest: send,
  prepareUnifiedRequestBody: prepare
}))
const requestSpec = {
  adapterPluginId: 'test',
  apiKey: '',
  baseUrl: '',
  model: 'gpt-4o',
  contextWindowTokens: 10_000
}
beforeEach(() => {
  send.mockReset().mockResolvedValue({ content: ' summary ' })
  prepare.mockReset().mockImplementation(async (request) => {
    const body = { messages: request.messages, system: request.systemPrompt, max_tokens: request.options.maxTokens }
    return { request, body, serializedBody: JSON.stringify(body) }
  })
})
describe('compactContext', () => {
  it('uses the shared summary prompt, no tools, sanitized overrides and the caller cancellation signal', async () => {
    const controller = new AbortController()
    expect(
      await compactContext({
        text: 'stable model evidence',
        previousSummary: 'prior facts',
        signal: controller.signal,
        requestSpec: {
          ...requestSpec,
          requestOverrides: {
            temperature: 0.2,
            thinking: { type: 'enabled' },
            tool_choice: 'auto'
          }
        }
      })
    ).toBe('summary')
    const { request } = send.mock.calls[0][0]
    expect(send.mock.calls[0][0]).toBe(await prepare.mock.results[0].value)
    expect(request.messages[0].content).toContain('stable model evidence')
    expect(request.messages[0].content).toContain('prior facts')
    expect(request.messages[0].content).toContain('Pending Tasks')
    expect(request.tools).toBeUndefined()
    expect(request.requestOverrides).toEqual({ temperature: 0.2 })
    expect(send.mock.calls[0][1]).toBe(controller.signal)
  })
  it('refuses oversized effective input before dispatch', async () => {
    const body = { messages: 'large evidence\n'.repeat(10_000), max_tokens: 2_048 }
    prepare.mockResolvedValue({ body, serializedBody: JSON.stringify(body) })
    await expect(compactContext({ text: 'small source', requestSpec })).rejects.toThrow(
      'Compression input exceeds'
    )
    expect(send).not.toHaveBeenCalled()
  })
  it('applies the estimated margin when counting switches to chunked encoding', async () => {
    const body = { messages: 'evidence line\n'.repeat(2_000), max_tokens: 1 }
    const tokenizer = new RequestTokenizer('gpt-4o')
    const tokens = tokenizer.countValue(body)
    expect(tokenizer.estimated).toBe(true)
    // Input falls between the 5% and 15% margin budgets.
    const window = Math.ceil((tokens + 1) / 0.9)
    prepare.mockResolvedValue({ body, serializedBody: JSON.stringify(body) })
    await expect(compactContext({
      text: 'source',
      requestSpec: { ...requestSpec, contextWindowTokens: window }
    })).rejects.toThrow('Compression input exceeds')
    expect(send).not.toHaveBeenCalled()
  })
  it('rejects empty summaries and checks cancellation after a slow provider', async () => {
    send.mockResolvedValue({ content: '' })
    await expect(compactContext({ text: 'source', requestSpec })).rejects.toThrow('empty summary')
    const controller = new AbortController()
    send.mockImplementation(async () => {
      controller.abort()
      return { content: 'summary' }
    })
    await expect(
      compactContext({
        text: 'source',
        requestSpec,
        signal: controller.signal
      })
    ).rejects.toThrow()
  })
})
