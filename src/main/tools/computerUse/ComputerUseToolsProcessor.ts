import {
  computerUseActions,
  type ComputerUseAction
} from '@tools/computerUse/actions'
import type { ComputerUseResultResponse } from '@tools/computerUse/index.d'
import type { EmbeddedToolExecutionContext } from '@tools/registry'
import {
  resolveComputerUseBackend,
  type ComputerUseBackendFactoryOptions,
  type ComputerUseBackendKind
} from './ComputerUseBackendFactory'
import type { ComputerUseBackend } from '@main/services/computerUse'
import {
  ComputerUseCodeActError,
  ComputerUseCodeActRuntime,
  type ComputerUseCodeActRuntimeOptions
} from './ComputerUseCodeActRuntime'

const asObject = (args: unknown): Record<string, unknown> =>
  args && typeof args === 'object' && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : {}

const requiredString = (args: unknown, key: string): string => {
  const value = asObject(args)[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${key} must be a non-empty string`)
  }
  return value
}

const optionalNumber = (args: unknown, key: string): number | undefined => {
  const value = asObject(args)[key]
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${key} must be a number`)
  }
  return value
}

const resolveSessionKey = (
  raw: Record<string, unknown>,
  context?: EmbeddedToolExecutionContext
): string => {
  if (typeof context?.chatUuid === 'string' && context.chatUuid.trim().length > 0) {
    return context.chatUuid.trim()
  }
  if (typeof raw.chat_uuid === 'string' && raw.chat_uuid.trim().length > 0) {
    return raw.chat_uuid.trim()
  }
  return 'default'
}

const toResponse = async (input: {
  kind: ComputerUseBackendKind
  action: () => Promise<unknown>
}): Promise<ComputerUseResultResponse> => {
  try {
    return {
      success: true,
      backend: input.kind,
      result: await input.action()
    }
  } catch (error) {
    if (error instanceof ComputerUseCodeActError) {
      return {
        success: false,
        backend: input.kind,
        error: error.message,
        result: error.runResult
      }
    }
    return {
      success: false,
      backend: input.kind,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export interface ComputerUseToolsProcessorOptions
  extends ComputerUseBackendFactoryOptions,
    ComputerUseCodeActRuntimeOptions {}

export class ComputerUseToolsProcessor {
  private readonly backend: ComputerUseBackend
  private readonly backendKind: ComputerUseBackendKind
  private readonly runtime: ComputerUseCodeActRuntime

  constructor(options: ComputerUseToolsProcessorOptions = {}) {
    const resolved = resolveComputerUseBackend(options)
    this.backend = resolved.backend
    this.backendKind = resolved.kind
    this.runtime = new ComputerUseCodeActRuntime(this.backend, {
      maxSteps: options.maxSteps
    })
  }

  async execute(
    args: unknown,
    context?: EmbeddedToolExecutionContext
  ): Promise<ComputerUseResultResponse> {
    const raw = asObject(args)
    const action = typeof raw.action === 'string' ? raw.action : undefined
    try {
      requiredString(args, 'action')
      if (!action || !Object.hasOwn(computerUseActions, action)) {
        throw new Error(`Unsupported computer_use action: ${action}`)
      }
      const contract = computerUseActions[action as ComputerUseAction]
      const allowed = new Set<string>([
        'action',
        'chat_uuid', // Injected by ToolExecutor; used for per-chat Code-Act session scoping.
        ...contract.required,
        ...contract.optional
      ])
      for (const key of Object.keys(raw)) {
        if (!allowed.has(key)) {
          throw new Error(`${key} is not supported for action ${action}`)
        }
      }
      for (const key of contract.required) {
        if (raw[key] === undefined || raw[key] === null) {
          throw new Error(`${key} is required for action ${action}`)
        }
      }

      const sessionKey = resolveSessionKey(raw, context)
      let response: ComputerUseResultResponse
      switch (action as ComputerUseAction) {
        case 'run':
          response = await this.run(raw, sessionKey, context)
          break
        case 'reset':
          response = await this.reset(sessionKey)
          break
        case 'status':
          response = await this.status()
          break
        case 'request_permissions':
          response = await this.requestPermissions()
          break
        case 'finish':
          response = await this.finish(sessionKey)
          break
      }
      return { ...response, action }
    } catch (error) {
      return {
        success: false,
        backend: this.backendKind,
        action,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  run(
    args: unknown,
    sessionKey = 'default',
    context?: EmbeddedToolExecutionContext
  ): Promise<ComputerUseResultResponse> {
    const code = requiredString(args, 'code')
    const timeoutMs = optionalNumber(args, 'timeoutMs')
    return toResponse({
      kind: this.backendKind,
      action: () =>
        this.runtime.run({
          code,
          timeoutMs,
          sessionKey,
          signal: context?.signal,
          onOutput: context?.onOutput
        })
    })
  }

  reset(sessionKey = 'default'): Promise<ComputerUseResultResponse> {
    return toResponse({
      kind: this.backendKind,
      action: async () => {
        this.runtime.reset(sessionKey)
        return { reset: true }
      }
    })
  }

  status(): Promise<ComputerUseResultResponse> {
    return toResponse({
      kind: this.backendKind,
      action: () => this.backend.diagnostics()
    })
  }

  requestPermissions(): Promise<ComputerUseResultResponse> {
    return toResponse({
      kind: this.backendKind,
      action: () => this.backend.requestPermissions()
    })
  }

  finish(sessionKey = 'default'): Promise<ComputerUseResultResponse> {
    return toResponse({
      kind: this.backendKind,
      action: async () => {
        await this.backend.finish()
        this.runtime.reset(sessionKey)
        return { finished: true }
      }
    })
  }
}

const defaultProcessor = new ComputerUseToolsProcessor()

export const processComputerUse = (
  args: unknown,
  context?: EmbeddedToolExecutionContext
): Promise<ComputerUseResultResponse> => defaultProcessor.execute(args, context)
