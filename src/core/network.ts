import * as http from 'node:http'
import * as https from 'node:https'
import { z } from 'zod'
import { sendBody } from './upload'
import type { Capabilities, Credentials, Provider } from '../shared/types'
import { classifyError, ProviderError, redact, remoteError } from './errors'
import { decodeEvents, parseSSE, type StreamEvent } from './sse'

export function validateProvider(input: Provider) {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  const path = input.modelsPath.trim()
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new ProviderError('bad_request', 'URL')
  }
  if (
    !/^https?:\/\/[^/]/i.test(baseUrl) ||
    /[\\?#\s]/.test(baseUrl) ||
    url.username ||
    url.password ||
    !/^\/?[^/]/.test(path) ||
    path.startsWith('//') ||
    /[\\?#:\s]/.test(path) ||
    /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path)
  ) {
    throw new ProviderError('bad_request', 'URL')
  }
  const loopback = ['localhost', '[::1]'].includes(url.hostname) || /^127(?:\.\d+){3}$/.test(url.hostname)
  if (!loopback && url.protocol === 'http:' && !input.allowHttp) {
    throw new ProviderError('http_confirmation', 'HTTP')
  }
  return { ...input, baseUrl, modelsPath: '/' + path.replace(/^\/+/, '') }
}

function requestHeaders(credentials: Credentials, chat: boolean) {
  const headers: Record<string, string> = Object.create(null)
  try {
    for (const [key, value] of Object.entries(credentials.headers)) {
      const name = key.toLowerCase()
      if (
        /^(host|connection|keep-alive|upgrade|transfer-encoding|content-length|te|expect|trailer|accept-encoding|proxy-.*)$/.test(
          name,
        )
      ) {
        throw new Error()
      }
      http.validateHeaderName(name)
      http.validateHeaderValue(name, value)
      headers[name] = value
    }
    if (credentials.key) {
      http.validateHeaderValue('authorization', credentials.key)
      headers.authorization = 'Bearer ' + credentials.key
    }
  } catch {
    throw new ProviderError('bad_request', 'HTTP headers')
  }
  headers.accept = chat ? 'text/event-stream, application/json' : 'application/json'
  if (chat) headers['content-type'] = 'application/json'
  return headers
}

async function readJson(response: http.IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > maxBytes) throw new ProviderError('protocol', 'JSON size')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new ProviderError('protocol', 'JSON')
  }
}

// Native HTTP does not follow redirects. Use one socket per request to keep
// the connection, first event and idle deadlines independent of pooled sockets.
async function* exchange<T>(
  provider: Provider,
  credentials: Credentials,
  signal: AbortSignal,
  consume: (response: http.IncomingMessage, received: () => void) => AsyncIterable<T>,
  body?: unknown,
) {
  const profile = validateProvider(provider)
  const chat = body !== undefined
  const url = new URL(profile.baseUrl + (chat ? '/chat/completions' : profile.modelsPath))
  const secure = url.protocol === 'https:'
  const transport = secure ? https : http
  const headers = requestHeaders(credentials, chat)
  const timeout = new AbortController()
  const combined = AbortSignal.any([signal, timeout.signal])
  let timer: ReturnType<typeof setTimeout> | undefined
  function arm(seconds: number) {
    clearTimeout(timer)
    timer = setTimeout(() => timeout.abort(), seconds * 1000)
  }
  let response: http.IncomingMessage | undefined
  try {
    arm(profile.connectTimeout)
    response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = transport.request(
        url,
        {
          method: chat ? 'POST' : 'GET',
          headers,
          agent: false,
          signal: combined,
        },
        resolve,
      )
      request.once('error', reject)
      request.once('socket', (socket) => {
        socket.once(secure ? 'secureConnect' : 'connect', () => {
          if (!combined.aborted) arm(profile.firstTimeout)
        })
      })
      if (chat) sendBody(request, body)
      else request.end()
    })
    const status = response.statusCode ?? 0
    if (status < 200 || status >= 300) {
      if (status >= 300 && status < 400) throw new ProviderError('protocol', 'HTTP ' + status)
      const error = await readJson(response, 64 * 1024).catch(() => undefined)
      throw remoteError(status, error, credentials)
    }
    yield* consume(response, () => arm(profile.idleTimeout))
  } catch (error) {
    if (signal.aborted) throw new ProviderError('aborted', 'AbortError')
    if (timeout.signal.aborted) throw new ProviderError('timeout', 'Timeout')
    if (chat && response && error instanceof Error && 'code' in error && error.code === 'ECONNRESET') {
      throw new ProviderError('interrupted', 'EOF')
    }
    const { kind, detail, param } = classifyError(error)
    throw new ProviderError(kind, detail, param)
  } finally {
    clearTimeout(timer)
    response?.destroy()
  }
}

const advertised = z.object({
  textInput: z.boolean().optional(),
  visionInput: z.boolean().optional(),
  fileInput: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  toolCalling: z.boolean().optional(),
  streaming: z.boolean().optional(),
  temperature: z.boolean().optional(),
  topP: z.boolean().optional(),
})
const modelList = z.object({
  data: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(512),
        context_length: z.number().int().positive().max(1_000_000_000).nullish().catch(undefined),
        max_output_tokens: z.number().int().positive().max(1_000_000_000).nullish().catch(undefined),
        reasoning_efforts: z.array(z.string().trim().min(1).max(64)).max(64).optional().catch(undefined),
        capabilities: advertised.optional().catch(undefined),
      }),
    )
    .max(10000),
})

export async function listModels(provider: Provider, credentials: Credentials, signal: AbortSignal) {
  for await (const raw of exchange(provider, credentials, signal, readSingle)) {
    if (raw && typeof raw === 'object' && 'error' in raw && raw.error)
      throw remoteError(200, raw, credentials)
    const parsed = modelList.safeParse(raw)
    if (!parsed.success) throw new ProviderError('protocol', 'models.data')
    const models = new Map<string, { id: string; api: Capabilities }>()
    for (const item of parsed.data.data) {
      const api: Capabilities = {}
      if (item.context_length) api.contextWindow = item.context_length
      if (item.max_output_tokens) api.maxOutputTokens = item.max_output_tokens
      if (item.reasoning_efforts) api.reasoningEfforts = item.reasoning_efforts
      for (const [name, value] of Object.entries(item.capabilities ?? {})) {
        Object.assign(api, { [name]: value ? 'yes' : 'no' })
      }
      if (
        redact(item.id, credentials) !== item.id ||
        item.reasoning_efforts?.some((value) => redact(value, credentials) !== value)
      ) {
        throw new ProviderError('protocol', 'models.data')
      }
      models.set(item.id, { id: item.id, api })
    }
    return [...models.values()]
  }
  throw new ProviderError('protocol', 'models')
}

async function* readSingle(response: http.IncomingMessage) {
  yield await readJson(response)
}

export async function* stream(
  provider: Provider,
  credentials: Credentials,
  body: unknown,
  signal: AbortSignal,
  think = false,
  observe?: (kind: 'delta' | 'refusal') => void,
): AsyncGenerator<StreamEvent> {
  yield* exchange(
    provider,
    credentials,
    signal,
    (response, received) => {
      return decodeEvents(
        parseSSE(response),
        provider.reasoningFields,
        credentials,
        think,
        received,
        observe,
      )
    },
    body,
  )
}
