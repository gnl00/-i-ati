import vm from 'node:vm'
import { format } from 'node:util'
import type {
  ComputerUseActionResult,
  ComputerUseBackend,
  ComputerUseNode,
  ComputerUseState,
  ComputerUseStateInput
} from '@main/services/computerUse'
import type {
  ComputerUseRunResult,
  ComputerUseStepTrace
} from '@tools/computerUse/index.d'
import type { EmbeddedToolOutputChunk } from '@tools/registry'

export const DEFAULT_CODE_ACT_TIMEOUT_MS = 60_000
export const MIN_CODE_ACT_TIMEOUT_MS = 1_000
export const MAX_CODE_ACT_TIMEOUT_MS = 300_000
export const DEFAULT_CODE_ACT_MAX_STEPS = 50

const MAX_LOG_ENTRIES = 100
const MAX_LOG_LINE_LENGTH = 2_000
const SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right'])

export interface ComputerUseNodeMatcher {
  role?: string
  title?: string
  titleIncludes?: string
  value?: string
  valueIncludes?: string
  descriptionIncludes?: string
  identifier?: string
  identifierIncludes?: string
  enabled?: boolean
}

export interface ComputerUseCodeActRunOptions {
  code: string
  timeoutMs?: number
  sessionKey?: string
  signal?: AbortSignal
  onOutput?: (chunk: EmbeddedToolOutputChunk) => void
}

export interface ComputerUseCodeActRuntimeOptions {
  maxSteps?: number
}

export class ComputerUseCodeActError extends Error {
  constructor(
    message: string,
    readonly runResult: ComputerUseRunResult
  ) {
    super(message)
    this.name = 'ComputerUseCodeActError'
  }
}

interface ReplSession {
  vmContext: vm.Context
  vars: Record<string, unknown>
  lastSnapshotId?: string
  lastState?: ComputerUseState
}

const HALLUCINATION_GUARDS: Record<string, string> = {
  document:
    'document is not available in computer_use; use cua.state(app) and cua.findNode(...) to inspect macOS Accessibility nodes.',
  window:
    'window is not available in computer_use; use cua.windows(app) and cua.state(app) instead.',
  localStorage:
    'localStorage is not available in computer_use; store cross-turn values on `vars` instead.',
  sessionStorage:
    'sessionStorage is not available in computer_use; store cross-turn values on `vars` instead.',
  navigator:
    'navigator is not available in computer_use; use cua.status() for runtime diagnostics.',
  require:
    'require is not available in the computer_use sandbox; use the provided `cua`, `vars`, `sleep`, and `console` APIs.',
  process:
    'process is not available in the computer_use sandbox; use `cua` APIs to interact with macOS apps.',
  fetch:
    'fetch is not available in the computer_use sandbox; use `cua` APIs for desktop automation.'
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const requireNonEmptyString = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`)
  }
  return value
}

const optionalString = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`)
  }
  return value
}

const requireFiniteNumber = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`)
  }
  return value
}

const optionalFiniteNumber = (
  value: unknown,
  field: string
): number | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`)
  }
  return value
}

const optionalBoolean = (value: unknown, field: string): boolean | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'boolean') {
    throw new Error(`${field} must be a boolean`)
  }
  return value
}

const toLowerString = (value: unknown): string =>
  typeof value === 'string'
    ? value.toLowerCase()
    : value === undefined || value === null
      ? ''
      : String(value).toLowerCase()

const extractNodes = (
  stateOrNodes: ComputerUseState | ComputerUseNode[] | undefined
): ComputerUseNode[] => {
  if (Array.isArray(stateOrNodes)) {
    return stateOrNodes
  }
  if (
    stateOrNodes &&
    typeof stateOrNodes === 'object' &&
    Array.isArray(stateOrNodes.nodes)
  ) {
    return stateOrNodes.nodes
  }
  throw new Error('findNodes expects a state object or an array of nodes')
}

const matchesNode = (
  node: ComputerUseNode,
  matcher: ComputerUseNodeMatcher
): boolean => {
  if (
    matcher.role !== undefined &&
    toLowerString(node.role) !== matcher.role.toLowerCase()
  ) {
    return false
  }
  if (
    matcher.title !== undefined &&
    toLowerString(node.title) !== matcher.title.toLowerCase()
  ) {
    return false
  }
  if (
    matcher.titleIncludes !== undefined &&
    !toLowerString(node.title).includes(matcher.titleIncludes.toLowerCase())
  ) {
    return false
  }
  if (
    matcher.value !== undefined &&
    toLowerString(node.value) !== matcher.value.toLowerCase()
  ) {
    return false
  }
  if (
    matcher.valueIncludes !== undefined &&
    !toLowerString(node.value).includes(matcher.valueIncludes.toLowerCase())
  ) {
    return false
  }
  if (
    matcher.descriptionIncludes !== undefined &&
    !toLowerString(node.description).includes(
      matcher.descriptionIncludes.toLowerCase()
    )
  ) {
    return false
  }
  if (
    matcher.identifier !== undefined &&
    toLowerString(node.identifier) !== matcher.identifier.toLowerCase()
  ) {
    return false
  }
  if (
    matcher.identifierIncludes !== undefined &&
    !toLowerString(node.identifier).includes(
      matcher.identifierIncludes.toLowerCase()
    )
  ) {
    return false
  }
  if (matcher.enabled !== undefined && node.enabled !== matcher.enabled) {
    return false
  }
  return true
}

const sanitizeValue = (
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0
): unknown => {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value)
  }
  if (typeof value === 'bigint') {
    return value.toString()
  }
  if (typeof value === 'symbol' || typeof value === 'function') {
    return `[${typeof value}]`
  }
  if (depth >= 8) {
    return '[MaxDepth]'
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message }
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]'
    }
    seen.add(value)
    if (Array.isArray(value)) {
      return value.map(item => sanitizeValue(item, seen, depth + 1))
    }
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) {
        output[key] = sanitizeValue(entry, seen, depth + 1)
      }
    }
    return output
  }
  return String(value)
}

const createReplSession = (): ReplSession => {
  const vars: Record<string, unknown> = Object.create(null)
  const vmContext = vm.createContext(
    { vars },
    { codeGeneration: { strings: false, wasm: false } }
  )

  const installGuards = vm.runInContext(
    `(function installGuards(guards) {
      for (const [name, message] of Object.entries(guards)) {
        Object.defineProperty(globalThis, name, {
          configurable: false,
          enumerable: false,
          get() {
            throw new Error(message)
          }
        })
      }
    })`,
    vmContext
  ) as (guards: Record<string, string>) => void
  installGuards(HALLUCINATION_GUARDS)

  return { vmContext, vars }
}

export class ComputerUseCodeActRuntime {
  private readonly sessions = new Map<string, ReplSession>()
  private readonly maxSteps: number

  constructor(
    private readonly backend: ComputerUseBackend,
    options: ComputerUseCodeActRuntimeOptions = {}
  ) {
    this.maxSteps = options.maxSteps ?? DEFAULT_CODE_ACT_MAX_STEPS
  }

  reset(sessionKey = 'default'): void {
    this.sessions.delete(sessionKey)
  }

  resetAll(): void {
    this.sessions.clear()
  }

  async run(options: ComputerUseCodeActRunOptions): Promise<ComputerUseRunResult> {
    const code = requireNonEmptyString(options.code, 'code')
    const timeoutMs =
      options.timeoutMs === undefined
        ? DEFAULT_CODE_ACT_TIMEOUT_MS
        : requireFiniteNumber(options.timeoutMs, 'timeoutMs')

    if (
      timeoutMs < MIN_CODE_ACT_TIMEOUT_MS ||
      timeoutMs > MAX_CODE_ACT_TIMEOUT_MS
    ) {
      throw new Error(
        `timeoutMs must be between ${MIN_CODE_ACT_TIMEOUT_MS} and ${MAX_CODE_ACT_TIMEOUT_MS}`
      )
    }

    const sessionKey = options.sessionKey?.trim() || 'default'
    let session = this.sessions.get(sessionKey)
    if (!session) {
      session = createReplSession()
      this.sessions.set(sessionKey, session)
    }

    const steps: ComputerUseStepTrace[] = []
    const logs: string[] = []
    const startedAt = Date.now()
    const deadlineAt = startedAt + timeoutMs
    let active = true
    let aborted = Boolean(options.signal?.aborted)
    let timedOut = false

    const assertActive = (): void => {
      if (aborted || options.signal?.aborted) {
        aborted = true
        throw new Error('computer_use script execution was cancelled')
      }
      if (timedOut || Date.now() >= deadlineAt) {
        timedOut = true
        throw new Error(
          `computer_use script timed out after ${timeoutMs}ms`
        )
      }
      if (!active) {
        throw new Error('computer_use script execution has already ended')
      }
    }

    const appendLog = (
      level: 'log' | 'warn' | 'error',
      args: unknown[]
    ): void => {
      const text = format(...args).slice(0, MAX_LOG_LINE_LENGTH)
      if (logs.length < MAX_LOG_ENTRIES) {
        logs.push(level === 'log' ? text : `[${level}] ${text}`)
      }
      options.onOutput?.({
        stream: level === 'error' ? 'stderr' : 'stdout',
        text: `${text}\n`
      })
    }

    const sandboxConsole = Object.freeze({
      log: (...args: unknown[]) => appendLog('log', args),
      info: (...args: unknown[]) => appendLog('log', args),
      warn: (...args: unknown[]) => appendLog('warn', args),
      error: (...args: unknown[]) => appendLog('error', args)
    })

    const sleep = async (ms: unknown): Promise<void> => {
      assertActive()
      const duration = requireFiniteNumber(ms, 'ms')
      if (duration < 0) {
        throw new Error('ms must be a non-negative number')
      }
      if (duration === 0) {
        return
      }
      const remaining = deadlineAt - Date.now()
      if (remaining <= 0) {
        timedOut = true
        throw new Error(`computer_use script timed out after ${timeoutMs}ms`)
      }
      const waitMs = Math.min(duration, remaining)
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          clearTimeout(timer)
          aborted = true
          reject(new Error('computer_use script execution was cancelled'))
        }
        const timer = setTimeout(() => {
          options.signal?.removeEventListener('abort', onAbort)
          if (duration > remaining) {
            timedOut = true
            reject(
              new Error(`computer_use script timed out after ${timeoutMs}ms`)
            )
            return
          }
          resolve()
        }, waitMs)
        options.signal?.addEventListener('abort', onAbort, { once: true })
      })
      assertActive()
    }

    const resolveSnapshotId = (explicitSnapshotId: unknown): string => {
      const provided = optionalString(explicitSnapshotId, 'snapshotId')
      if (provided && provided.trim().length > 0) {
        return provided
      }
      if (session.lastSnapshotId) {
        return session.lastSnapshotId
      }
      throw new Error(
        'snapshotId is required; call await cua.state(app) first or pass snapshotId explicitly.'
      )
    }

    const trackStateFromAction = (result: ComputerUseActionResult): void => {
      if (result?.state?.metadata?.id) {
        session.lastSnapshotId = result.state.metadata.id
        session.lastState = result.state
      }
    }

    const invokeStep = async <T>(
      method: string,
      args: Record<string, unknown>,
      fn: () => Promise<T>
    ): Promise<T> => {
      assertActive()
      if (steps.length >= this.maxSteps) {
        throw new Error(
          `computer_use step limit exceeded (max ${this.maxSteps} steps per run)`
        )
      }
      const stepNumber = steps.length + 1
      const stepStart = Date.now()
      const trace: ComputerUseStepTrace = {
        step: stepNumber,
        method,
        args: sanitizeValue(args) as Record<string, unknown>,
        ok: false,
        durationMs: 0
      }
      steps.push(trace)
      try {
        const output = await fn()
        trace.ok = true
        trace.durationMs = Date.now() - stepStart
        return output
      } catch (error) {
        trace.ok = false
        trace.durationMs = Date.now() - stepStart
        trace.error = error instanceof Error ? error.message : String(error)
        throw error
      }
    }

    const cuaApi = {
      status: (): Promise<unknown> =>
        invokeStep('status', {}, () => this.backend.diagnostics()),
      apps: (): Promise<unknown> =>
        invokeStep('apps', {}, () => this.backend.listApps()),
      runningApps: (): Promise<unknown> =>
        invokeStep('runningApps', {}, () => this.backend.runningApps()),
      openApp: (input: string | { app: string }): Promise<ComputerUseActionResult> => {
        const app =
          typeof input === 'string'
            ? requireNonEmptyString(input, 'app')
            : requireNonEmptyString(asRecord(input).app, 'app')
        return invokeStep('openApp', { app }, () =>
          this.backend.openApp({ app })
        )
      },
      windows: (input: string | { app: string }): Promise<unknown> => {
        const app =
          typeof input === 'string'
            ? requireNonEmptyString(input, 'app')
            : requireNonEmptyString(asRecord(input).app, 'app')
        return invokeStep('windows', { app }, () =>
          this.backend.listWindows({ app })
        )
      },
      state: async (
        input: string | ComputerUseStateInput
      ): Promise<ComputerUseState> => {
        const normalized: ComputerUseStateInput =
          typeof input === 'string'
            ? { app: requireNonEmptyString(input, 'app') }
            : {
                app: requireNonEmptyString(asRecord(input).app, 'app'),
                windowTitle: optionalString(
                  asRecord(input).windowTitle,
                  'windowTitle'
                ),
                windowId: optionalFiniteNumber(
                  asRecord(input).windowId,
                  'windowId'
                ),
                includeScreenshot: optionalBoolean(
                  asRecord(input).includeScreenshot,
                  'includeScreenshot'
                )
              }
        const stateResult = await invokeStep(
          'state',
          normalized as unknown as Record<string, unknown>,
          () => this.backend.state(normalized)
        )
        if (stateResult?.metadata?.id) {
          session.lastSnapshotId = stateResult.metadata.id
        }
        session.lastState = stateResult
        return stateResult
      },
      clickElement: async (
        target:
          | number
          | {
              snapshotId?: string
              elementIndex: number
              includeScreenshotAfter?: boolean
            }
      ): Promise<ComputerUseActionResult> => {
        const record = typeof target === 'number' ? {} : asRecord(target)
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          elementIndex:
            typeof target === 'number'
              ? requireFiniteNumber(target, 'elementIndex')
              : requireFiniteNumber(record.elementIndex, 'elementIndex'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('clickElement', payload, () =>
          this.backend.clickElement(payload)
        )
        trackStateFromAction(result)
        return result
      },
      clickCoordinate: async (input: {
        snapshotId?: string
        x: number
        y: number
        includeScreenshotAfter?: boolean
      }): Promise<ComputerUseActionResult> => {
        const record = asRecord(input)
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          x: requireFiniteNumber(record.x, 'x'),
          y: requireFiniteNumber(record.y, 'y'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('clickCoordinate', payload, () =>
          this.backend.clickCoordinate(payload)
        )
        trackStateFromAction(result)
        return result
      },
      click: async (
        target:
          | number
          | {
              snapshotId?: string
              elementIndex?: number
              x?: number
              y?: number
              includeScreenshotAfter?: boolean
            }
      ): Promise<ComputerUseActionResult> => {
        if (typeof target === 'number') {
          return cuaApi.clickElement(target)
        }
        const record = asRecord(target)
        if (record.elementIndex !== undefined && record.elementIndex !== null) {
          return cuaApi.clickElement({
            snapshotId: optionalString(record.snapshotId, 'snapshotId'),
            elementIndex: requireFiniteNumber(
              record.elementIndex,
              'elementIndex'
            ),
            includeScreenshotAfter: optionalBoolean(
              record.includeScreenshotAfter,
              'includeScreenshotAfter'
            )
          })
        }
        if (record.x !== undefined || record.y !== undefined) {
          return cuaApi.clickCoordinate({
            snapshotId: optionalString(record.snapshotId, 'snapshotId'),
            x: requireFiniteNumber(record.x, 'x'),
            y: requireFiniteNumber(record.y, 'y'),
            includeScreenshotAfter: optionalBoolean(
              record.includeScreenshotAfter,
              'includeScreenshotAfter'
            )
          })
        }
        throw new Error(
          'click requires an elementIndex (number or { elementIndex }) or coordinates ({ x, y })'
        )
      },
      typeText: async (
        textOrInput:
          | string
          | {
              snapshotId?: string
              text: string
              elementIndex?: number
              includeScreenshotAfter?: boolean
            },
        elementIndex?: number
      ): Promise<ComputerUseActionResult> => {
        const record =
          typeof textOrInput === 'string' ? {} : asRecord(textOrInput)
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          text:
            typeof textOrInput === 'string'
              ? requireNonEmptyString(textOrInput, 'text')
              : requireNonEmptyString(record.text, 'text'),
          elementIndex:
            typeof textOrInput === 'string'
              ? optionalFiniteNumber(elementIndex, 'elementIndex')
              : optionalFiniteNumber(record.elementIndex, 'elementIndex'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('typeText', payload, () =>
          this.backend.typeText(payload)
        )
        trackStateFromAction(result)
        return result
      },
      setValue: async (
        elementIndexOrInput:
          | number
          | {
              snapshotId?: string
              elementIndex: number
              value: string
              includeScreenshotAfter?: boolean
            },
        value?: string
      ): Promise<ComputerUseActionResult> => {
        const record =
          typeof elementIndexOrInput === 'number'
            ? {}
            : asRecord(elementIndexOrInput)
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          elementIndex:
            typeof elementIndexOrInput === 'number'
              ? requireFiniteNumber(elementIndexOrInput, 'elementIndex')
              : requireFiniteNumber(record.elementIndex, 'elementIndex'),
          value:
            typeof elementIndexOrInput === 'number'
              ? requireNonEmptyString(value, 'value')
              : requireNonEmptyString(record.value, 'value'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('setValue', payload, () =>
          this.backend.setValue(payload)
        )
        trackStateFromAction(result)
        return result
      },
      pressKey: async (
        keyOrInput:
          | string
          | {
              snapshotId?: string
              key: string
              includeScreenshotAfter?: boolean
            }
      ): Promise<ComputerUseActionResult> => {
        const record =
          typeof keyOrInput === 'string' ? {} : asRecord(keyOrInput)
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          key:
            typeof keyOrInput === 'string'
              ? requireNonEmptyString(keyOrInput, 'key')
              : requireNonEmptyString(record.key, 'key'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('pressKey', payload, () =>
          this.backend.pressKey(payload)
        )
        trackStateFromAction(result)
        return result
      },
      scroll: async (input: {
        snapshotId?: string
        elementIndex: number
        direction: 'up' | 'down' | 'left' | 'right'
        pages?: number
        includeScreenshotAfter?: boolean
      }): Promise<ComputerUseActionResult> => {
        const record = asRecord(input)
        const direction = requireNonEmptyString(record.direction, 'direction')
        if (!SCROLL_DIRECTIONS.has(direction)) {
          throw new Error('direction must be one of up, down, left, right')
        }
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          elementIndex: requireFiniteNumber(
            record.elementIndex,
            'elementIndex'
          ),
          direction: direction as 'up' | 'down' | 'left' | 'right',
          pages: optionalFiniteNumber(record.pages, 'pages'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('scroll', payload, () =>
          this.backend.scroll(payload)
        )
        trackStateFromAction(result)
        return result
      },
      drag: async (input: {
        snapshotId?: string
        fromX: number
        fromY: number
        toX: number
        toY: number
        includeScreenshotAfter?: boolean
      }): Promise<ComputerUseActionResult> => {
        const record = asRecord(input)
        const payload = {
          snapshotId: resolveSnapshotId(record.snapshotId),
          fromX: requireFiniteNumber(record.fromX, 'fromX'),
          fromY: requireFiniteNumber(record.fromY, 'fromY'),
          toX: requireFiniteNumber(record.toX, 'toX'),
          toY: requireFiniteNumber(record.toY, 'toY'),
          includeScreenshotAfter: optionalBoolean(
            record.includeScreenshotAfter,
            'includeScreenshotAfter'
          )
        }
        const result = await invokeStep('drag', payload, () =>
          this.backend.drag(payload)
        )
        trackStateFromAction(result)
        return result
      },
      finish: async (): Promise<{ finished: true }> => {
        await invokeStep('finish', {}, () => this.backend.finish())
        session.lastSnapshotId = undefined
        session.lastState = undefined
        return { finished: true }
      },
      sleep,
      findNodes: (
        stateOrNodes: ComputerUseState | ComputerUseNode[],
        matcher: ComputerUseNodeMatcher = {}
      ): ComputerUseNode[] =>
        extractNodes(stateOrNodes).filter(node =>
          matchesNode(node, asRecord(matcher) as ComputerUseNodeMatcher)
        ),
      findNode: (
        stateOrNodes: ComputerUseState | ComputerUseNode[],
        matcher: ComputerUseNodeMatcher = {}
      ): ComputerUseNode | null =>
        extractNodes(stateOrNodes).find(node =>
          matchesNode(node, asRecord(matcher) as ComputerUseNodeMatcher)
        ) ?? null,
      lastSnapshotId: (): string | undefined => session.lastSnapshotId,
      lastState: (): ComputerUseState | undefined => session.lastState
    }

    const validCuaMethods = Object.keys(cuaApi).sort().join(', ')
    const cuaProxy = new Proxy(Object.freeze(cuaApi), {
      get(target, prop, receiver): unknown {
        if (typeof prop === 'symbol' || prop === 'then') {
          return undefined
        }
        if (Object.hasOwn(target, prop)) {
          return Reflect.get(target, prop, receiver)
        }
        throw new Error(
          `Unknown cua method "${String(prop)}". Available methods: ${validCuaMethods}`
        )
      }
    })

    const wrappedSource = `(async function __cua_run__(cua, vars, sleep, console) {\n'use strict';\n${code}\n})(__cua__, vars, __sleep__, __console__)`
    const script = new vm.Script(wrappedSource, {
      filename: 'computer-use-codeact.js'
    })

    let timeoutHandle: NodeJS.Timeout | undefined
    const onAbort = (): void => {
      aborted = true
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      assertActive()
      Object.assign(session.vmContext, {
        __cua__: cuaProxy,
        __sleep__: sleep,
        __console__: sandboxConsole
      })

      const executionPromise = Promise.resolve(
        script.runInContext(session.vmContext, {
          timeout: timeoutMs
        })
      )
      // Prevent unhandled rejection if timeout or abort wins the race.
      executionPromise.catch(() => {})

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          timedOut = true
          reject(new Error(`computer_use script timed out after ${timeoutMs}ms`))
        }, timeoutMs)
      })

      const abortPromise = options.signal
        ? new Promise<never>((_, reject) => {
            if (options.signal?.aborted) {
              reject(new Error('computer_use script execution was cancelled'))
              return
            }
            options.signal?.addEventListener(
              'abort',
              () => reject(new Error('computer_use script execution was cancelled')),
              { once: true }
            )
          })
        : undefined

      const racers: Promise<unknown>[] = [executionPromise, timeoutPromise]
      if (abortPromise) {
        racers.push(abortPromise)
      }

      const rawValue = await Promise.race(racers)

      return {
        value: sanitizeValue(rawValue),
        steps,
        logs,
        lastSnapshotId: session.lastSnapshotId
      }
    } catch (error) {
      const failedStep = steps.find(step => !step.ok)?.step
      const message = error instanceof Error ? error.message : String(error)
      throw new ComputerUseCodeActError(message, {
        steps,
        logs,
        lastSnapshotId: session.lastSnapshotId,
        failedStep
      })
    } finally {
      active = false
      delete session.vmContext.__cua__
      delete session.vmContext.__sleep__
      delete session.vmContext.__console__
      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
      }
      options.signal?.removeEventListener('abort', onAbort)
    }
  }
}
