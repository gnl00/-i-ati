import { RunEventEmitterFactory } from '@main/orchestration/chat/run/infrastructure'
import { RUN_MAINTENANCE_EVENTS, type PostRunPlan } from '@shared/run/maintenance-events'
import { AppConfigStore } from '@main/hosts/chat/config/AppConfigStore'
import type { MeasuredCompressionStrategy } from '../maintenance/MessageCompressionService'
import { CompressionJobService } from './CompressionJobService'
import { TitleJobService } from './TitleJobService'
import type { PostRunJobInput } from './types'
import { createPostRunEmitter } from './utils'

interface PreparedPostRun {
  status: PostRunPlan
  config: IAppConfig | null
  compression?: MeasuredCompressionStrategy
}

export class PostRunJobService {
  private readonly pending = new Set<Promise<void>>()
  constructor(
    private readonly emitterFactory = new RunEventEmitterFactory(),
    private readonly appConfigStore = new AppConfigStore(),
    private readonly titleJobService = new TitleJobService(emitterFactory),
    private readonly compressionJobService = new CompressionJobService(emitterFactory)
  ) {}

  getPlan(args: PostRunJobInput): PreparedPostRun {
    const config = this.appConfigStore.getConfig()
    const compressionPlan = config ? this.compressionJobService.plan(args, config) : undefined
    const compression = compressionPlan?.strategy
    const status: PostRunPlan = {
      title: config && this.titleJobService.shouldRun(args, config) ? 'pending' : 'skipped',
      compression: compression ? 'pending' : 'skipped'
    }
    if (compressionPlan) {
      status.compressionDecision = compressionPlan.decision
    }
    return { config, compression, status }
  }

  emitPlan(args: PostRunJobInput, plan: PreparedPostRun): void {
    const emitter = createPostRunEmitter(this.emitterFactory, args)
    emitter.emit(RUN_MAINTENANCE_EVENTS.POSTRUN_PLAN, plan.status)
  }

  async run(args: PostRunJobInput, plan = this.getPlan(args)): Promise<void> {
    const task = this.runJobs(args, plan)
    this.pending.add(task)
    try { await task } finally { this.pending.delete(task) }
  }

  get hasPendingJobs(): boolean {
    return this.pending.size > 0
  }

  async waitForIdle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending])
  }

  private async runJobs(args: PostRunJobInput, plan: PreparedPostRun): Promise<void> {
    const { config } = plan
    if (!config) return
    await Promise.allSettled([
      plan.status.title === 'pending' ? this.titleJobService.run(args, config) : Promise.resolve(),
      plan.compression ? this.compressionJobService.run(args, config, plan.compression) : Promise.resolve()
    ])
  }
}
