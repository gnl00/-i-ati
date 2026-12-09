import { describe, expect, it, vi } from 'vitest'
import type { ComputerUseBackend } from '@main/services/computerUse'
import type { ComputerUseRunResult } from '@tools/computerUse/index.d'
import { ComputerUseToolsProcessor } from '../ComputerUseToolsProcessor'
import {
  resolveComputerUseBackend,
  resetComputerUseBackendForTests
} from '../ComputerUseBackendFactory'

const createBackend = (): ComputerUseBackend => ({
  diagnostics: vi.fn(async () => ({
    helperPath: '/tmp/kwwk-computer-use-bridge',
    permissions: {
      accessibilityTrusted: true,
      screenCaptureTrusted: false
    },
    codeSigning: {
      signed: true,
      identifier: 'com.example.bridge'
    }
  })),
  requestPermissions: vi.fn(async () => ({
    accessibilityTrusted: true,
    screenCaptureTrusted: true
  })),
  listApps: vi.fn(async () => [
    { name: 'Finder', bundleId: 'com.apple.finder' }
  ]),
  runningApps: vi.fn(async () => [{ name: 'Finder', pid: 1 }]),
  openApp: vi.fn(async input => ({ text: `opened ${input.app}` })),
  listWindows: vi.fn(async input => [{ appName: input.app, title: 'Main' }]),
  state: vi.fn(async input => ({
    metadata: { id: 'snapshot-1', app: input.app },
    nodes: [
      { index: 1, role: 'AXButton', title: 'New Folder', enabled: true },
      { index: 2, role: 'AXTextField', title: 'Search', value: '', enabled: true }
    ]
  })),
  clickElement: vi.fn(async input => ({
    text: `clicked ${input.elementIndex}`
  })),
  clickCoordinate: vi.fn(async input => ({
    text: `clicked ${input.x},${input.y}`
  })),
  typeText: vi.fn(async input => ({ text: input.text })),
  setValue: vi.fn(async input => ({ text: input.value })),
  pressKey: vi.fn(async input => ({ text: input.key })),
  scroll: vi.fn(async input => ({ text: input.direction })),
  drag: vi.fn(async input => ({ text: `${input.fromX}->${input.toX}` })),
  finish: vi.fn(async () => {})
})

describe('ComputerUseToolsProcessor', () => {
  it('dispatches lifecycle actions directly', async () => {
    const backend = createBackend()
    const processor = new ComputerUseToolsProcessor({ backend })

    const status = await processor.execute({ action: 'status' })
    const permissions = await processor.execute({ action: 'request_permissions' })
    const reset = await processor.execute({ action: 'reset' })
    const finish = await processor.execute({ action: 'finish' })

    expect(status).toEqual({
      success: true,
      backend: 'kwwk',
      action: 'status',
      result: {
        helperPath: '/tmp/kwwk-computer-use-bridge',
        permissions: {
          accessibilityTrusted: true,
          screenCaptureTrusted: false
        },
        codeSigning: {
          signed: true,
          identifier: 'com.example.bridge'
        }
      }
    })
    expect(permissions).toEqual({
      success: true,
      backend: 'kwwk',
      action: 'request_permissions',
      result: {
        accessibilityTrusted: true,
        screenCaptureTrusted: true
      }
    })
    expect(reset).toEqual({
      success: true,
      backend: 'kwwk',
      action: 'reset',
      result: { reset: true }
    })
    expect(finish).toEqual({
      success: true,
      backend: 'kwwk',
      action: 'finish',
      result: { finished: true }
    })
    expect(backend.diagnostics).toHaveBeenCalledTimes(1)
    expect(backend.requestPermissions).toHaveBeenCalledTimes(1)
    expect(backend.finish).toHaveBeenCalledTimes(1)
  })

  it.each([
    null,
    [],
    {},
    { action: 3 },
    { action: 'unknown' },
    { action: 'toString' },
    { action: 'click_element', snapshotId: 's1', elementIndex: 1 },
    { action: 'status', code: 'return 1' },
    { action: 'run' },
    { action: 'run', code: '' },
    { action: 'run', code: '   ' },
    { action: 'run', code: 'return 1', timeoutMs: 'fast' },
    { action: 'run', code: 'return 1', timeoutMs: 100 },
    { action: 'run', code: 'return 1', timeoutMs: 999_999 },
    { action: 'run', code: 'return 1', app: 'Finder' }
  ])('returns a structured validation error for %j', async args => {
    const backend = createBackend()
    const result = await new ComputerUseToolsProcessor({ backend }).execute(args)
    expect(result).toMatchObject({
      success: false,
      backend: 'kwwk',
      error: expect.any(String)
    })
    for (const method of Object.values(backend)) {
      expect(method).not.toHaveBeenCalled()
    }
  })

  it('executes a multi-step Code-Act workflow in a single tool call and auto-reuses snapshotId', async () => {
    const backend = createBackend()
    const processor = new ComputerUseToolsProcessor({ backend })
    const streamed: Array<{ stream: string; text: string }> = []

    const response = await processor.execute(
      {
        action: 'run',
        code: `
          await cua.openApp('Finder')
          const s = await cua.state({ app: 'Finder', includeScreenshot: true })
          const btn = cua.findNode(s, { role: 'AXButton', titleIncludes: 'new' })
          console.log('found button', btn.index)
          await cua.click(btn.index)
          await cua.typeText('report', 2)
          await cua.pressKey('Enter')
          return { clicked: btn.title, snapshot: cua.lastSnapshotId() }
        `
      },
      {
        chatUuid: 'chat-a',
        onOutput: chunk => streamed.push(chunk)
      }
    )

    expect(response.success).toBe(true)
    expect(response.action).toBe('run')
    const runResult = response.result as ComputerUseRunResult
    expect(runResult.value).toEqual({
      clicked: 'New Folder',
      snapshot: 'snapshot-1'
    })
    expect(runResult.lastSnapshotId).toBe('snapshot-1')
    expect(runResult.logs).toEqual(['found button 1'])
    expect(streamed).toEqual([{ stream: 'stdout', text: 'found button 1\n' }])
    expect(runResult.steps.map(step => step.method)).toEqual([
      'openApp',
      'state',
      'clickElement',
      'typeText',
      'pressKey'
    ])
    expect(runResult.steps.every(step => step.ok)).toBe(true)

    expect(backend.openApp).toHaveBeenCalledWith({ app: 'Finder' })
    expect(backend.state).toHaveBeenCalledWith({
      app: 'Finder',
      windowTitle: undefined,
      windowId: undefined,
      includeScreenshot: true
    })
    expect(backend.clickElement).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      elementIndex: 1,
      includeScreenshotAfter: undefined
    })
    expect(backend.typeText).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      text: 'report',
      elementIndex: 2,
      includeScreenshotAfter: undefined
    })
    expect(backend.pressKey).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      key: 'Enter',
      includeScreenshotAfter: undefined
    })
  })

  it('supports every cua backend operation inside run', async () => {
    const backend = createBackend()
    const processor = new ComputerUseToolsProcessor({ backend })

    const response = await processor.execute({
      action: 'run',
      code: `
        const diag = await cua.status()
        const allApps = await cua.apps()
        const running = await cua.runningApps()
        const wins = await cua.windows('Finder')
        const st = await cua.state('Finder')
        const matches = cua.findNodes(st, { enabled: true })
        await cua.click({ x: 10, y: 20 })
        await cua.setValue(2, 'updated')
        await cua.scroll({ elementIndex: 2, direction: 'down', pages: 2 })
        await cua.drag({ fromX: 1, fromY: 2, toX: 3, toY: 4 })
        await cua.sleep(0)
        await cua.finish()
        return {
          signed: diag.codeSigning.signed,
          apps: allApps.length,
          running: running.length,
          wins: wins.length,
          matches: matches.length
        }
      `
    })

    expect(response.success).toBe(true)
    expect((response.result as ComputerUseRunResult).value).toEqual({
      signed: true,
      apps: 1,
      running: 1,
      wins: 1,
      matches: 2
    })
    expect(backend.clickCoordinate).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      x: 10,
      y: 20,
      includeScreenshotAfter: undefined
    })
    expect(backend.setValue).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      elementIndex: 2,
      value: 'updated',
      includeScreenshotAfter: undefined
    })
    expect(backend.scroll).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      elementIndex: 2,
      direction: 'down',
      pages: 2,
      includeScreenshotAfter: undefined
    })
    expect(backend.drag).toHaveBeenCalledWith({
      snapshotId: 'snapshot-1',
      fromX: 1,
      fromY: 2,
      toX: 3,
      toY: 4,
      includeScreenshotAfter: undefined
    })
    expect(backend.finish).toHaveBeenCalledTimes(1)
  })

  it('persists vars and lastSnapshotId per chat and clears them on reset or finish', async () => {
    const backend = createBackend()
    const processor = new ComputerUseToolsProcessor({ backend })

    await processor.execute(
      {
        action: 'run',
        code: `
          await cua.state('Finder')
          vars.targetIndex = 1
        `
      },
      { chatUuid: 'chat-1' }
    )

    // Same chat reuses vars and snapshotId without calling state again
    const turn2 = await processor.execute(
      {
        action: 'run',
        code: `
          await cua.click(vars.targetIndex)
          return { idx: vars.targetIndex, snap: cua.lastSnapshotId() }
        `
      },
      { chatUuid: 'chat-1' }
    )
    expect(turn2.success).toBe(true)
    expect((turn2.result as ComputerUseRunResult).value).toEqual({
      idx: 1,
      snap: 'snapshot-1'
    })

    // Different chat has isolated vars and no snapshotId
    const otherChat = await processor.execute(
      {
        action: 'run',
        code: `return { idx: vars.targetIndex ?? null, snap: cua.lastSnapshotId() ?? null }`
      },
      { chatUuid: 'chat-2' }
    )
    expect(otherChat.success).toBe(true)
    expect((otherChat.result as ComputerUseRunResult).value).toEqual({
      idx: null,
      snap: null
    })

    // Reset clears chat-1 state
    await processor.execute({ action: 'reset' }, { chatUuid: 'chat-1' })
    const afterReset = await processor.execute(
      {
        action: 'run',
        code: `return { idx: vars.targetIndex ?? null, snap: cua.lastSnapshotId() ?? null }`
      },
      { chatUuid: 'chat-1' }
    )
    expect((afterReset.result as ComputerUseRunResult).value).toEqual({
      idx: null,
      snap: null
    })
  })

  it('returns partial step trace and error details when a later step fails', async () => {
    const backend = createBackend()
    vi.mocked(backend.clickCoordinate).mockRejectedValue(
      new Error('Screenshot-backed snapshot required')
    )
    const processor = new ComputerUseToolsProcessor({ backend })

    const response = await processor.execute({
      action: 'run',
      code: `
        await cua.state('Finder')
        console.log('captured state')
        await cua.clickCoordinate({ x: 1, y: 2 })
        await cua.pressKey('Enter')
      `
    })

    expect(response).toEqual({
      success: false,
      backend: 'kwwk',
      action: 'run',
      error: 'Screenshot-backed snapshot required',
      result: {
        steps: [
          expect.objectContaining({ step: 1, method: 'state', ok: true }),
          expect.objectContaining({
            step: 2,
            method: 'clickCoordinate',
            ok: false,
            error: 'Screenshot-backed snapshot required'
          })
        ],
        logs: ['captured state'],
        lastSnapshotId: 'snapshot-1',
        failedStep: 2
      }
    })
    expect(backend.pressKey).not.toHaveBeenCalled()
  })

  it('blocks browser/node hallucination globals and unknown cua methods with actionable errors', async () => {
    const backend = createBackend()
    const processor = new ComputerUseToolsProcessor({ backend })

    const domAccess = await processor.execute({
      action: 'run',
      code: `return document.querySelector('button')`
    })
    expect(domAccess.success).toBe(false)
    expect(domAccess.error).toContain('document is not available')

    const requireAccess = await processor.execute({
      action: 'run',
      code: `return require('node:fs')`
    })
    expect(requireAccess.success).toBe(false)
    expect(requireAccess.error).toContain('require is not available')

    const unknownMethod = await processor.execute({
      action: 'run',
      code: `return await cua.click_element(1)`
    })
    expect(unknownMethod.success).toBe(false)
    expect(unknownMethod.error).toContain('Unknown cua method "click_element"')
  })

  it('enforces maxSteps, cancellation, and timeout limits', async () => {
    const backend = createBackend()
    const processor = new ComputerUseToolsProcessor({ backend, maxSteps: 2 })

    const stepLimited = await processor.execute({
      action: 'run',
      code: `
        await cua.apps()
        await cua.runningApps()
        await cua.status()
      `
    })
    expect(stepLimited.success).toBe(false)
    expect(stepLimited.error).toContain('step limit exceeded')
    expect((stepLimited.result as ComputerUseRunResult).steps).toHaveLength(2)

    const controller = new AbortController()
    controller.abort()
    const cancelled = await processor.execute(
      {
        action: 'run',
        code: `await cua.apps()`
      },
      { signal: controller.signal }
    )
    expect(cancelled.success).toBe(false)
    expect(cancelled.error).toContain('cancelled')

    const timedOut = await processor.execute({
      action: 'run',
      code: `await sleep(5000)`,
      timeoutMs: 1000
    })
    expect(timedOut.success).toBe(false)
    expect(timedOut.error).toContain('timed out')
  })

  it('rejects unsupported backend selector values', () => {
    resetComputerUseBackendForTests()
    const previous = process.env.ATI_COMPUTER_USE_BACKEND
    process.env.ATI_COMPUTER_USE_BACKEND = 'unknown'

    try {
      expect(() => resolveComputerUseBackend()).toThrow(
        'Unsupported computer-use backend'
      )
    } finally {
      if (previous === undefined) {
        delete process.env.ATI_COMPUTER_USE_BACKEND
      } else {
        process.env.ATI_COMPUTER_USE_BACKEND = previous
      }
      resetComputerUseBackendForTests()
    }
  })
})
