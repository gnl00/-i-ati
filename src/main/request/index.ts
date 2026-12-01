import { randomUUID } from 'crypto'
import { configDb } from '@main/db/config'
import { pluginDb } from '@main/db/plugins'
import { createLogger } from '@main/logging/LogService'
import { formatLocalIsoTimestamp } from '@main/logging/time'
import {
  getRequestAdapterPluginById,
  isRequestAdapterPluginEnabled,
  resolveAdapterForRequest
} from './adapters/index'
import { RequestDebugLogger } from './RequestDebugLogger'
import { RequestPayloadExtensionPipeline } from './payload/RequestPayloadExtensionPipeline'

const logger = createLogger('UnifiedRequest')
const requestDebugLogger = new RequestDebugLogger()
const requestPayloadExtensionPipeline = new RequestPayloadExtensionPipeline()
const REQUEST_ERROR_METADATA = '__requestErrorMetadata'

type RequestErrorKind = 'abort' | 'http' | 'network' | 'unknown'

export interface RequestErrorMetadata {
  kind: RequestErrorKind
  retriable: boolean
  name?: string
  message: string
  code?: string
  status?: number
  statusText?: string
  requestId?: string
  detail?: string
  causeName?: string
  causeMessage?: string
  causeCode?: string
}

type RequestErrorWithMetadata = Error & {
  __requestLogged?: boolean
  code?: string
  [REQUEST_ERROR_METADATA]?: RequestErrorMetadata
}

const toObjectLike = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined

const getStringField = (
  value: Record<string, unknown> | undefined,
  key: string
): string | undefined => {
  const field = value?.[key]
  return typeof field === 'string' ? field : undefined
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET'
])

const looksLikeNetworkError = (
  error: Error,
  causeName?: string,
  causeMessage?: string,
  causeCode?: string,
  errorCode?: string
): boolean => {
  const message = error.message.toLowerCase()
  const name = error.name.toLowerCase()
  const causeNameLower = causeName?.toLowerCase()
  const causeMessageLower = causeMessage?.toLowerCase()

  return (
    message.includes('fetch failed') ||
    message.includes('failed to fetch') ||
    message.includes('terminated') ||
    message.includes('networkerror') ||
    name.includes('network') ||
    causeNameLower?.includes('network') === true ||
    causeNameLower?.includes('socket') === true ||
    causeMessageLower?.includes('socket') === true ||
    causeMessageLower?.includes('network') === true ||
    (causeCode ? NETWORK_ERROR_CODES.has(causeCode) : false) ||
    (errorCode ? NETWORK_ERROR_CODES.has(errorCode) : false)
  )
}

const normalizeRequestError = (
  error: unknown,
  signal: AbortSignal | null,
  httpContext?: {
    status: number
    statusText: string
    requestId?: string
    detail?: string
    message?: string
  }
): RequestErrorMetadata => {
  if (httpContext) {
    return {
      kind: 'http',
      retriable:
        httpContext.status === 408 || httpContext.status === 429 || httpContext.status >= 500,
      name: 'HTTPError',
      message: httpContext.message || `HTTP ${httpContext.status} ${httpContext.statusText}`.trim(),
      status: httpContext.status,
      statusText: httpContext.statusText,
      requestId: httpContext.requestId,
      detail: httpContext.detail
    }
  }

  if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
    return {
      kind: 'abort',
      retriable: false,
      name: error instanceof Error ? error.name : 'AbortError',
      message: error instanceof Error ? error.message : 'Request aborted'
    }
  }

  const cause = error instanceof Error ? toObjectLike(error.cause) : undefined
  const causeCode = getStringField(cause, 'code')
  const causeMessage = getStringField(cause, 'message')
  const causeName = getStringField(cause, 'name')
  const errorCode = error instanceof Error ? getStringField(toObjectLike(error), 'code') : undefined

  if (
    error instanceof Error &&
    looksLikeNetworkError(error, causeName, causeMessage, causeCode, errorCode)
  ) {
    return {
      kind: 'network',
      retriable: true,
      name: error.name,
      message: error.message,
      code: errorCode,
      causeName,
      causeMessage,
      causeCode
    }
  }

  if (error instanceof Error) {
    return {
      kind: 'unknown',
      retriable: false,
      name: error.name,
      message: error.message,
      code: errorCode,
      causeName,
      causeMessage,
      causeCode
    }
  }

  return {
    kind: 'unknown',
    retriable: false,
    message: String(error)
  }
}

const attachRequestErrorMetadata = (
  error: Error,
  metadata: RequestErrorMetadata
): RequestErrorWithMetadata => {
  const errorWithMetadata = error as RequestErrorWithMetadata
  errorWithMetadata[REQUEST_ERROR_METADATA] = metadata
  if (!errorWithMetadata.code && (metadata.code || metadata.causeCode)) {
    errorWithMetadata.code = metadata.code || metadata.causeCode
  }
  return errorWithMetadata
}

const isRequestDebugLogEnabled = (): boolean => {
  try {
    return configDb.getConfig()?.tools?.streamChunkDebugEnabled ?? false
  } catch {
    return false
  }
}

const logRequestBodyIfDebugEnabled = async (
  requestBody: unknown,
  serializedBody: string,
  requestLogId: string,
  context: {
    baseUrl: string
    adapterPluginId: string
    model: string
    endpoint: string
    stream: boolean
  }
): Promise<void> => {
  if (!isRequestDebugLogEnabled()) return

  try {
    await requestDebugLogger.writeRequestBody({
      requestLogId,
      time: formatLocalIsoTimestamp(),
      ...context,
      body: requestBody,
      serializedBody
    })
  } catch (error) {
    logger.warn('request_debug.write_failed', error)
  }
}

const logRequestFailure = (
  req: IUnifiedRequest,
  adapterPluginId: string,
  endpoint: string | undefined,
  signal: AbortSignal | null,
  metadata: RequestErrorMetadata,
  phase?: 'stream'
): void => {
  logger.error('request.failed', {
    baseUrl: req.baseUrl,
    adapterPluginId,
    model: req.model,
    endpoint,
    stream: req.stream ?? true,
    signalAborted: Boolean(signal?.aborted),
    phase,
    ...metadata
  })
}

const enrichAndLogRequestError = (
  error: unknown,
  req: IUnifiedRequest,
  adapterPluginId: string,
  endpoint: string | undefined,
  signal: AbortSignal | null,
  phase?: 'stream'
): unknown => {
  const metadata = getRequestErrorMetadata(error) ?? normalizeRequestError(error, signal)
  const enrichedError = error instanceof Error ? attachRequestErrorMetadata(error, metadata) : error
  const logged = error instanceof Error && (error as RequestErrorWithMetadata).__requestLogged

  if (!logged) {
    logRequestFailure(req, adapterPluginId, endpoint, signal, metadata, phase)
  }

  if (enrichedError instanceof Error) {
    ;(enrichedError as RequestErrorWithMetadata).__requestLogged = true
  }

  return enrichedError
}

async function* withStreamRequestLifecycle(
  stream: AsyncIterable<IUnifiedResponse>,
  context: {
    req: IUnifiedRequest
    adapterPluginId: string
    endpoint: string | undefined
    signal: AbortSignal | null
    afterFetch: () => void
  }
): AsyncGenerator<IUnifiedResponse, void, unknown> {
  try {
    for await (const chunk of stream) {
      yield chunk
    }
  } catch (error) {
    throw enrichAndLogRequestError(
      error,
      context.req,
      context.adapterPluginId,
      context.endpoint,
      context.signal,
      'stream'
    )
  } finally {
    context.afterFetch()
  }
}

export const getRequestErrorMetadata = (error: unknown): RequestErrorMetadata | undefined => {
  if (!error || typeof error !== 'object') {
    return undefined
  }
  return (error as RequestErrorWithMetadata)[REQUEST_ERROR_METADATA]
}

export interface PreparedUnifiedRequest {
  readonly request: IUnifiedRequest
  readonly adapter: Awaited<ReturnType<typeof resolveAdapterForRequest>>
  readonly body: Record<string, unknown>
  readonly serializedBody: string
}

/** One logical model request owns its provider payload and stream parser instance. */
export const prepareUnifiedRequestBody = async (
  req: IUnifiedRequest
): Promise<PreparedUnifiedRequest> => {
  const plugins = pluginDb.getPlugins()
  const pluginConfigs = plugins?.length ? undefined : pluginDb.getPluginConfigs()

  const adapterPluginId = req.adapterPluginId

  if (!isRequestAdapterPluginEnabled(pluginConfigs, adapterPluginId, plugins)) {
    const plugin = getRequestAdapterPluginById(adapterPluginId, plugins)
    const pluginName = plugin?.name ?? adapterPluginId
    throw new Error(`Request adapter plugin disabled: ${pluginName}`)
  }

  if (!adapterPluginId) {
    throw new Error('Missing adapter plugin id')
  }
  const adapter = await resolveAdapterForRequest(adapterPluginId)

  const requestBody = adapter.buildRequest(req)
  requestPayloadExtensionPipeline.apply({
    request: req,
    body: requestBody
  })
  if (
    req.requestOverrides &&
    typeof req.requestOverrides === 'object' &&
    !Array.isArray(req.requestOverrides)
  ) {
    applyRequestOverrides(requestBody, req.requestOverrides)
  }
  if (requestBody.stream !== false && adapter.supportsStreamOptionsUsage()) {
    if (!requestBody.stream_options || typeof requestBody.stream_options !== 'object') {
      requestBody.stream_options = { include_usage: true }
    } else if (requestBody.stream_options.include_usage === undefined) {
      requestBody.stream_options.include_usage = true
    }
  }
  return { request: req, adapter, body: requestBody, serializedBody: JSON.stringify(requestBody) }
}

type UnifiedChatResponse = IUnifiedResponse | AsyncIterable<IUnifiedResponse> | undefined
type FetchLifecycle = [signal: AbortSignal | null, beforeFetch: () => void, afterFetch: () => void]

export function unifiedChatRequest(
  request: IUnifiedRequest & { stream: false }, ...lifecycle: FetchLifecycle
): Promise<IUnifiedResponse>
export function unifiedChatRequest(
  request: IUnifiedRequest, ...lifecycle: FetchLifecycle
): Promise<UnifiedChatResponse>
export async function unifiedChatRequest(
  request: IUnifiedRequest, ...lifecycle: FetchLifecycle
): Promise<UnifiedChatResponse> {
  return sendPreparedUnifiedRequest(await prepareUnifiedRequestBody(request), ...lifecycle)
}

export const sendPreparedUnifiedRequest = async (
  prepared: PreparedUnifiedRequest,
  signal: AbortSignal | null,
  beforeFetch: () => void,
  afterFetch: () => void
): Promise<UnifiedChatResponse> => {
  const { request: req, adapter, body, serializedBody } = prepared
  const adapterPluginId = req.adapterPluginId
  const headers = adapter.buildHeaders(req)
  beforeFetch()
  let endpoint: string | undefined
  let shouldRunAfterFetch = true
  const requestLogId = randomUUID()
  try {
    // Use adapter to construct complete endpoint URL
    const resolvedEndpoint: string = adapter.getEndpoint(req.baseUrl, req)
    endpoint = resolvedEndpoint
    signal?.throwIfAborted()
    logger.info('request.dispatch', {
      baseUrl: req.baseUrl,
      adapterPluginId,
      model: req.model,
      endpoint: resolvedEndpoint,
      stream: req.stream ?? true
    })
    await logRequestBodyIfDebugEnabled(body, serializedBody, requestLogId, {
      baseUrl: req.baseUrl,
      adapterPluginId,
      model: req.model,
      endpoint: resolvedEndpoint,
      stream: req.stream ?? true
    })

    const fetchResponse = await fetch(resolvedEndpoint, {
      method: 'POST',
      headers,
      signal,
      body: serializedBody
    })

    if (!fetchResponse.ok) {
      const rawText = await fetchResponse.text()
      let errorJson: {
        request_id?: string
        message?: string
        error?: { request_id?: string; message?: string }
      } | null = null
      try {
        errorJson = rawText ? JSON.parse(rawText) : null
      } catch {
        errorJson = null
      }

      const status = fetchResponse.status
      const statusText = fetchResponse.statusText
      const requestId = errorJson?.request_id || errorJson?.error?.request_id
      const errorMessage = errorJson?.error?.message || errorJson?.message
      const detail = errorJson ? JSON.stringify(errorJson) : rawText

      const summary = [
        `HTTP ${status} ${statusText}`.trim(),
        requestId ? `request_id=${requestId}` : '',
        errorMessage ? `message=${errorMessage}` : '',
        detail ? `body=${detail}` : ''
      ]
        .filter(Boolean)
        .join(' | ')

      const metadata = normalizeRequestError(undefined, signal, {
        status,
        statusText,
        requestId,
        detail,
        message: summary
      })
      const requestError = attachRequestErrorMetadata(new Error(summary), metadata)
      logRequestFailure(req, adapterPluginId, endpoint, signal, metadata)
      requestError.__requestLogged = true
      throw requestError
    }
    const streamEnabled = req.stream ?? true
    if (streamEnabled) {
      const reader = fetchResponse.body?.pipeThrough(new TextDecoderStream()).getReader()
      if (!reader) {
        return undefined
      }

      shouldRunAfterFetch = false
      return withStreamRequestLifecycle(adapter.transformStreamResponse(reader), {
        req,
        adapterPluginId,
        endpoint,
        signal,
        afterFetch
      })
    } else {
      const response = adapter.parseResponse(await fetchResponse.json())
      return response
    }
  } catch (error) {
    throw enrichAndLogRequestError(error, req, adapterPluginId, endpoint, signal)
  } finally {
    if (shouldRunAfterFetch) {
      afterFetch()
    }
  }
}

const FORBIDDEN_OVERRIDE_KEYS = new Set(['stream', 'messages', 'tools', 'model'])

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const hasForbiddenKey = (obj: unknown): boolean => {
  if (!isPlainObject(obj)) return false
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_OVERRIDE_KEYS.has(key)) return true
    if (isPlainObject(value) && hasForbiddenKey(value)) return true
    if (Array.isArray(value)) {
      for (const item of value) {
        if (hasForbiddenKey(item)) return true
      }
    }
  }
  return false
}

const applyRequestOverrides = (target: Record<string, unknown>, overrides: Record<string, unknown>): void => {
  if (hasForbiddenKey(overrides)) {
    logger.warn('request_overrides.forbidden_keys_ignored')
    return
  }
  mergeDeep(target, overrides)
}

const mergeDeep = (target: unknown, source: unknown): void => {
  if (!isPlainObject(source) || !isPlainObject(target)) {
    return
  }
  Object.entries(source).forEach(([key, value]) => {
    if (FORBIDDEN_OVERRIDE_KEYS.has(key)) {
      return
    }
    if (isPlainObject(value)) {
      if (!isPlainObject(target[key])) {
        target[key] = {}
      }
      mergeDeep(target[key], value)
    } else {
      target[key] = value
    }
  })
}
