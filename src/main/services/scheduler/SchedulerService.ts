import { v4 as uuidv4 } from 'uuid'
import { chatDb } from '@main/db/chat'
import { configDb } from '@main/db/config'
import { planningDb } from '@main/db/planning'
import { RunService } from '@main/orchestration/chat/run'
import { createSchedulerLogger } from '@main/logging/LogService'
import { SCHEDULE_EVENTS } from '@shared/schedule/events'
import { resolveLiteModelRef } from '@shared/services/ChatModelResolver'
import { notifyTerminalRunFailure } from '@main/notifications/AgentNotificationSink'
import { ScheduleEventEmitter } from './event-emitter'
import { cronScheduleCalculator } from './CronScheduleCalculator'
import { createScheduledExecutionChat } from './ScheduledExecutionChat'
import { SCHEDULE_MISFIRE_GRACE_MS } from '@main/db/dao/ScheduledTaskDao'
import type { ClaimedScheduledRun, ScheduledTaskRow, ScheduledTaskRunRow } from '@main/db/dao/ScheduledTaskDao'

type ScheduledTaskPayload = { prompt?: string; modelRef?: ModelRef }

const MAX_TIMEOUT_DELAY_MS = 2_147_483_647
const MIN_DUE_RETRY_DELAY_MS = 1000
const RETRY_BASE_DELAY_MS = 30_000
const RETRY_MAX_DELAY_MS = 15 * 60_000

function isModelRef(value: unknown): value is ModelRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.accountId === 'string'
    && candidate.accountId.trim().length > 0
    && typeof candidate.modelId === 'string'
    && candidate.modelId.trim().length > 0
}

export const calculateScheduleRetryDelay = (attempt: number): number =>
  Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * (2 ** Math.max(0, attempt - 1)))

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null
  private dueTimer: NodeJS.Timeout | null = null
  private isTicking = false
  private readonly runService = new RunService()
  private readonly logger = createSchedulerLogger('SchedulerService')

  get hasPendingWork(): boolean {
    return this.isTicking
  }

  start(intervalMs = 10000): void {
    if (this.timer) return
    this.recoverInterruptedRuns()
    this.timer = setInterval(() => void this.runTickAndReschedule(), intervalMs)
    void this.runTickAndReschedule()
    this.logger.info('scheduler.started', { intervalMs })
  }

  stop(): void {
    const wasRunning = Boolean(this.timer || this.dueTimer)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.clearDueTimer()
    if (wasRunning) this.logger.info('scheduler.stopped')
  }

  wake(): void {
    if (!this.timer) return
    void this.runTickAndReschedule()
  }

  cancelTask(taskId: string, reason = 'Cancelled by user'): ScheduledTaskRow | undefined {
    const task = planningDb.getScheduledTaskById(taskId)
    if (!task) return undefined
    const { submissionId } = planningDb.cancelScheduledTask(taskId, reason, Date.now())
    if (submissionId) this.runService.cancel(submissionId)
    this.emitScheduleUpdated(taskId)
    this.wake()
    return planningDb.getScheduledTaskById(taskId)
  }

  dismissTask(taskId: string): ScheduledTaskRow | undefined {
    planningDb.dismissScheduledTask(taskId, Date.now())
    this.emitScheduleUpdated(taskId)
    return planningDb.getScheduledTaskById(taskId)
  }

  private recoverInterruptedRuns(): void {
    const now = Date.now()
    for (const item of planningDb.listRunningScheduledTaskRuns()) {
      const nextRun = item.task.schedule_type === 'cron' ? this.buildNextRunOrNull(item.task, now) : null
      planningDb.recoverScheduledTaskRun(item.run.id, nextRun, now)
      this.emitRunFinished(item.task.id, item.run.id)
      this.emitScheduleUpdated(item.task.id)
      this.logger.warn('task.recovered_interrupted', { taskId: item.task.id, runId: item.run.id })
    }
  }

  private async runTickAndReschedule(): Promise<void> {
    await this.tick()
    this.scheduleNextDueTask()
  }

  private clearDueTimer(): void {
    if (this.dueTimer) clearTimeout(this.dueTimer)
    this.dueTimer = null
  }

  private scheduleNextDueTask(): void {
    this.clearDueTimer()
    try {
      const nextTask = planningDb.getScheduledTasksByStatus('pending', 1)[0]
      if (!nextTask) return
      const rawDelayMs = nextTask.run_at - Date.now()
      const delayMs = Math.min(MAX_TIMEOUT_DELAY_MS, rawDelayMs <= 0 ? MIN_DUE_RETRY_DELAY_MS : rawDelayMs)
      this.dueTimer = setTimeout(() => {
        this.dueTimer = null
        void this.runTickAndReschedule()
      }, delayMs)
      this.logger.debug('next_due_task.scheduled', { taskId: nextTask.id, runAt: nextTask.run_at, delayMs })
    } catch (error) {
      this.logger.error('next_due_task.schedule_failed', error)
    }
  }

  private async tick(): Promise<void> {
    if (this.isTicking) return
    this.isTicking = true
    try {
      for (let index = 0; index < 5; index += 1) {
        const now = Date.now()
        this.reconcilePendingRuns(now)
        const item = planningDb.claimDueScheduledTaskRuns(now, 1)[0]
        if (!item) break
        await this.runTask(item)
      }
    } catch (error) {
      this.logger.error('tick.failed', error)
    } finally {
      this.isTicking = false
    }
  }

  private reconcilePendingRuns(now: number): void {
    const cutoff = now - SCHEDULE_MISFIRE_GRACE_MS
    for (const task of planningDb.getScheduledTasks()) {
      if (task.status !== 'pending' || task.run_at > now) continue
      const run = planningDb.getActiveScheduledTaskRun(task.id)
      if (!run || run.status !== 'pending' || run.next_attempt_at > now) continue

      let nextRun: ScheduledTaskRunRow | null = null
      let reason: string
      if (task.schedule_type === 'cron' && (run.attempt_count === 0 || run.next_attempt_at < cutoff) && task.cron_expression && task.timezone) {
        let latest: number
        try {
          latest = cronScheduleCalculator.latest(task.cron_expression, task.timezone, now)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          planningDb.failScheduledTaskRun(run.id, message, null, null, now)
          this.emitRunFinished(task.id, run.id)
          this.emitScheduleUpdated(task.id)
          this.logger.error('cron.reconcile_failed', { taskId: task.id, runId: run.id, error: message })
          continue
        }
        if (latest > run.scheduled_for) {
          nextRun = latest >= cutoff ? this.buildRun(task, latest) : this.buildNextRunOrNull(task, now)
          reason = latest >= cutoff ? 'Superseded by a newer cron occurrence' : 'Missed scheduled time by more than 15 minutes'
        } else if (run.next_attempt_at < cutoff) {
          nextRun = this.buildNextRunOrNull(task, now)
          reason = 'Missed scheduled time by more than 15 minutes'
        } else continue
      } else if (run.next_attempt_at < cutoff) {
        nextRun = task.schedule_type === 'cron' ? this.buildNextRunOrNull(task, now) : null
        reason = run.attempt_count > 0 ? 'Missed retry by more than 15 minutes' : 'Missed scheduled time by more than 15 minutes'
      } else continue

      planningDb.skipScheduledTaskRun(run.id, reason, nextRun, now)
      this.emitRunFinished(task.id, run.id)
      this.emitScheduleUpdated(task.id)
      this.logger.info('task.skipped', { taskId: task.id, runId: run.id, reason, nextRunAt: nextRun?.scheduled_for })
    }
  }

  private async runTask({ task, run }: ClaimedScheduledRun): Promise<void> {
    let sourceChat: ChatEntity | undefined
    let executionChat: ChatEntity | undefined
    let activeRun = run
    let executionSucceeded = false
    try {
      const submissionId = uuidv4()
      const started = planningDb.startScheduledTaskRunAttempt(run.id, submissionId, Date.now())
      if (!started) throw new Error(`Scheduled run unavailable: ${run.id}`)
      activeRun = started

      sourceChat = chatDb.getChatByUuid(task.chat_uuid)
      if (!sourceChat?.id || !sourceChat.uuid) throw new Error(`Chat not found for chat_uuid=${task.chat_uuid}`)

      const payload = this.parsePayload(task.payload)
      if (typeof task.goal !== 'string' || !task.goal.trim()) {
        throw new Error(`Scheduled task goal must be a non-empty string: ${task.id}`)
      }
      const textCtx = payload.prompt?.trim() || task.goal
      if (typeof textCtx !== 'string' || !textCtx.trim()) {
        throw new Error(`Scheduled task instruction must be a non-empty string: ${task.id}`)
      }
      const modelRef = payload.modelRef ?? this.resolveFallbackModelRef() ?? sourceChat.modelRef
      if (!isModelRef(modelRef)) throw new Error(`No valid modelRef resolved for chat_uuid=${task.chat_uuid}`)

      const currentTaskBeforeChat = planningDb.getScheduledTaskById(task.id)
      if (currentTaskBeforeChat?.status === 'cancelled') {
        throw new Error('Scheduled execution cancelled before chat creation')
      }

      const sourceChatForAttempt = sourceChat
      executionChat = await createScheduledExecutionChat({
        sourceChat: sourceChatForAttempt,
        modelRef,
        canContinue: () => {
          if (!this.isRunRunnable(task.id, run.id)) return false
          if (!this.isSourceChatCurrent(task.chat_uuid, sourceChatForAttempt)) {
            throw new Error('Source chat changed before scheduled execution')
          }
          return true
        }
      })

      if (!this.isSourceChatCurrent(task.chat_uuid, sourceChatForAttempt)) {
        throw new Error('Source chat changed before scheduled execution')
      }

      const binding = planningDb.createExecutionChatAndBindAttempt(
        run.id,
        started.attempt_count,
        submissionId,
        executionChat,
        Date.now()
      )
      executionChat = binding.chat
      activeRun = binding.run

      const emitter = new ScheduleEventEmitter({ chatId: executionChat.id, chatUuid: executionChat.uuid })
      this.logger.info('task.started', { taskId: task.id, runId: run.id, submissionId, attempt: started.attempt_count })
      emitter.emit(SCHEDULE_EVENTS.STARTED, {
        task,
        run: binding.run,
        submissionId,
        attempt: started.attempt_count,
        executionChat
      })

      if (!this.isRunRunnable(task.id, run.id)) {
        throw new Error('Scheduled execution cancelled before model execution')
      }

      const result = await this.runService.submit({
        submissionId,
        chatId: executionChat.id,
        chatUuid: executionChat.uuid,
        modelRef,
        input: {
          textCtx,
          mediaCtx: [],
          source: 'schedule',
          stream: true,
          permissionApprovalMode: executionChat.permissionApprovalMode,
          nativeNotification: {
            notifyOnFailure: started.attempt_count >= Math.max(1, task.max_attempts),
            occurrenceKey: run.id
          }
        }
      }).completion
      executionSucceeded = true

      const currentTask = planningDb.getScheduledTaskById(task.id)
      if (currentTask?.status === 'cancelled') {
        this.emitRunFinished(task.id, run.id)
        return
      }

      const nextRun = task.schedule_type === 'cron' ? this.buildNextRun(task, Date.now()) : null
      planningDb.completeScheduledTaskRun(run.id, result.assistantMessageId ?? null, nextRun, Date.now())
      this.emitMessages(emitter, result.userMessageId, result.assistantMessageId)
      this.emitRunFinished(task.id, run.id)
      this.emitScheduleUpdated(task.id)
      this.logger.info('task.completed', { taskId: task.id, runId: run.id, attempt: started.attempt_count })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const currentTask = planningDb.getScheduledTaskById(task.id)
      if (currentTask?.status === 'cancelled') {
        this.emitRunFinished(task.id, run.id)
        this.logger.info('task.cancelled', { taskId: task.id, runId: run.id })
        return
      }
      const attempt = activeRun.attempt_count
      const maxAttempts = Math.max(1, task.max_attempts)
      const retryAt = attempt > 0 && attempt < maxAttempts
        ? Date.now() + calculateScheduleRetryDelay(attempt)
        : null
      const nextRun = retryAt === null && task.schedule_type === 'cron' ? this.buildNextRunOrNull(task, Date.now()) : null
      planningDb.failScheduledTaskRun(run.id, message, retryAt, nextRun, Date.now())
      if (retryAt === null) {
        if (currentTask && !executionSucceeded) {
          notifyTerminalRunFailure({
            title: executionChat?.title ?? sourceChat?.title ?? task.goal,
            body: message,
            occurrenceKey: run.id
          })
        }
        this.emitRunFinished(task.id, run.id)
      }
      this.emitScheduleUpdated(task.id)
      this.logger.error('task.failed', { taskId: task.id, runId: run.id, attempt, retryAt, error: message })
    }
  }

  private buildNextRun(task: ScheduledTaskRow, after: number): ScheduledTaskRunRow {
    if (!task.cron_expression || !task.timezone) throw new Error(`Cron schedule is incomplete: ${task.id}`)
    const scheduledFor = cronScheduleCalculator.next(task.cron_expression, task.timezone, after)
    return this.buildRun(task, scheduledFor)
  }

  private buildRun(task: ScheduledTaskRow, scheduledFor: number): ScheduledTaskRunRow {
    const now = Date.now()
    return {
      id: uuidv4(), task_id: task.id, scheduled_for: scheduledFor, next_attempt_at: scheduledFor,
      status: 'pending', attempt_count: 0, submission_id: null, execution_chat_uuid: null, started_at: null, finished_at: null,
      last_error: null, result_message_id: null, created_at: now, updated_at: now
    }
  }

  private buildNextRunOrNull(task: ScheduledTaskRow, after: number): ScheduledTaskRunRow | null {
    try {
      return this.buildNextRun(task, after)
    } catch (error) {
      this.logger.error('cron.next_occurrence_failed', {
        taskId: task.id,
        error: error instanceof Error ? error.message : String(error)
      })
      return null
    }
  }

  private emitMessages(emitter: ScheduleEventEmitter, userId?: number, assistantId?: number): void {
    for (const id of [userId, assistantId]) {
      if (!id) continue
      const message = chatDb.getMessageById(id)
      if (message) emitter.emit(SCHEDULE_EVENTS.MESSAGE_CREATED, { message })
    }
  }

  private parsePayload(payload: string | null): ScheduledTaskPayload {
    if (!payload) return {}
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch { return {} }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const candidate = parsed as Record<string, unknown>
    const prompt = candidate.prompt
    if (prompt !== undefined && prompt !== null && typeof prompt !== 'string') {
      throw new Error('Scheduled payload prompt must be a string')
    }
    const modelRef = candidate.modelRef
    if (modelRef !== undefined && modelRef !== null && !isModelRef(modelRef)) {
      throw new Error('Scheduled payload modelRef must include accountId and modelId strings')
    }

    return {
      ...(typeof prompt === 'string' ? { prompt } : {}),
      ...(isModelRef(modelRef) ? { modelRef: { accountId: modelRef.accountId, modelId: modelRef.modelId } } : {})
    }
  }

  private resolveFallbackModelRef(): ModelRef | undefined {
    const config = configDb.getConfig()
    return config ? resolveLiteModelRef(config) : undefined
  }

  private isRunRunnable(taskId: string, runId: string): boolean {
    const task = planningDb.getScheduledTaskById(taskId)
    const run = planningDb.getScheduledTaskRuns(taskId).find(item => item.id === runId)
    return task?.status === 'running' && run?.status === 'running'
  }

  private isSourceChatCurrent(chatUuid: string, sourceChat: ChatEntity): boolean {
    const current = chatDb.getChatByUuid(chatUuid)
    return Boolean(
      current?.id
      && current.uuid === sourceChat.uuid
      && current.id === sourceChat.id
      && (current.workspacePath || null) === (sourceChat.workspacePath || null)
    )
  }

  private emitRunFinished(taskId: string, runId: string): void {
    const task = planningDb.getScheduledTaskById(taskId)
    const run = planningDb.getScheduledTaskRuns(taskId).find(item => item.id === runId)
    if (!task || !run) return
    const chatUuid = run.execution_chat_uuid ?? task.chat_uuid
    const chat = chatDb.getChatByUuid(chatUuid)
    new ScheduleEventEmitter({ chatId: chat?.id, chatUuid }).emit(SCHEDULE_EVENTS.RUN_FINISHED, { task, run })
  }

  private emitScheduleUpdated(taskId: string): void {
    const task = planningDb.getScheduledTaskById(taskId)
    if (!task) return
    const chat = chatDb.getChatByUuid(task.chat_uuid)
    new ScheduleEventEmitter({ chatId: chat?.id, chatUuid: task.chat_uuid }).emit(SCHEDULE_EVENTS.UPDATED, { task })
  }
}

export const schedulerService = new SchedulerService()
