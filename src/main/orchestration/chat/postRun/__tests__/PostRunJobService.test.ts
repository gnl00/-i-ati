import { describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ run: vi.fn(), compressionPlan: vi.fn() }))
vi.mock('@main/orchestration/chat/run/infrastructure', () => ({ RunEventEmitterFactory: class {} }))
vi.mock('@main/hosts/chat/config/AppConfigStore', () => ({ AppConfigStore: class { getConfig(): object { return {} } } }))
vi.mock('../TitleJobService', () => ({ TitleJobService: class { run = state.run; shouldRun = (): boolean => false } }))
vi.mock('../CompressionJobService', () => ({ CompressionJobService: class { plan = state.compressionPlan } }))
import { PostRunJobService } from '../PostRunJobService'
import type { PostRunJobInput } from '../types'

describe('post-run shutdown barrier', () => {
  it('marks compression pending only when the compression strategy approves it', () => {
    const jobs = new PostRunJobService()
    state.compressionPlan.mockReturnValue({
      decision: { reason: 'below_threshold', usedTokenCount: 12, triggerTokenRatio: 0.7 }
    })
    expect(jobs.getPlan({} as PostRunJobInput).status).toEqual({
      title: 'skipped',
      compression: 'skipped',
      compressionDecision: { reason: 'below_threshold', usedTokenCount: 12, triggerTokenRatio: 0.7 }
    })
    state.compressionPlan.mockReturnValue({
      strategy: { shouldCompress: true },
      decision: { reason: 'threshold_reached', usedTokenCount: 900, triggerTokenRatio: 0.7 }
    })
    expect(jobs.getPlan({} as PostRunJobInput).status).toEqual({
      title: 'skipped',
      compression: 'pending',
      compressionDecision: { reason: 'threshold_reached', usedTokenCount: 900, triggerTokenRatio: 0.7 }
    })
  })
  it('waits for background work to settle before allowing database shutdown', async () => {
    let finish!: () => void
    state.run.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const jobs = new PostRunJobService()
    const running = jobs.run({} as PostRunJobInput, { status: { title: 'pending', compression: 'skipped' }, config: {} as IAppConfig })
    let drained = false
    const drain = jobs.waitForIdle().then(() => { drained = true })
    await Promise.resolve()
    expect(drained).toBe(false)
    finish()
    await running
    await drain
    expect(drained).toBe(true)
  })
  it('also drains failed jobs without leaving the shutdown barrier pending', async () => {
    state.run.mockRejectedValue(new Error('failed'))
    const jobs = new PostRunJobService()
    await jobs.run({} as PostRunJobInput, { status: { title: 'pending', compression: 'skipped' }, config: {} as IAppConfig })
    await jobs.waitForIdle()
  })
})
