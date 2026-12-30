import { z } from 'zod'
import type { Credentials, Usage } from '../shared/types'
import { ProviderError, redact, remoteError, secretValues } from './errors'

export type StreamEvent =
  | { type: 'text_delta' | 'reasoning_delta'; text: string }
  | ({ type: 'usage' } & Usage)
  | { type: 'finish'; reason: string }

const maxEvent = 4 * 1024 * 1024
const maxResponse = 32 * 1024 * 1024

function parseJSON(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch {
    throw new ProviderError('protocol', 'JSON')
  }
}

export async function* parseSSE(source: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = ''
  let afterCR = false
  let data: string[] = []
  let total = 0
  let eventSize = 0
  // Some compatible providers respond with ordinary JSON even for stream:true,
  // occasionally with an incorrect or missing Content-Type.
  let detected = false
  let json = false
  function* line(text: string) {
    if (!detected && text.trim()) {
      detected = true
      json = text.trimStart().startsWith('{')
    }
    if (json) {
      eventSize += text.length + 1
      if (eventSize > maxResponse) throw new ProviderError('protocol', 'JSON size')
      data.push(text)
    } else if (text === '') {
      const raw = data.join('\n')
      data = []
      eventSize = 0
      if (raw.trim()) yield raw.trim() === '[DONE]' ? '[DONE]' : parseJSON(raw)
    } else if (text.startsWith('data:')) {
      eventSize += text.length
      if (eventSize > maxEvent) throw new ProviderError('protocol', 'SSE size')
      data.push(text.slice(5).replace(/^ /, ''))
    }
  }
  for await (const bytes of source) {
    total += bytes.byteLength
    if (total > maxResponse) throw new ProviderError('protocol', 'SSE size')
    let chunk: string
    try {
      chunk = decoder.decode(bytes, { stream: true })
    } catch {
      throw new ProviderError('protocol', 'UTF-8')
    }
    if (!chunk) continue
    // CR alone ends a line immediately. Ignore a following LF across packet boundaries.
    if (afterCR && chunk.startsWith('\n')) chunk = chunk.slice(1)
    afterCR = chunk.endsWith('\r')
    const lines = chunk.split(/\r\n|[\r\n]/)
    lines[0] = pending + lines[0]
    pending = lines.pop()!
    if (pending.length > maxEvent) throw new ProviderError('protocol', 'SSE size')
    for (const text of lines) yield* line(text)
  }
  try {
    pending += decoder.decode()
  } catch {
    throw new ProviderError('protocol', 'UTF-8')
  }
  if (pending) yield* line(pending)
  if (json) yield parseJSON(data.join('\n'))
  else yield* line('')
}

const count = z.number().int().nonnegative()
const usageSchema = z.object({
  prompt_tokens: count.nullish(),
  completion_tokens: count.nullish(),
  prompt_tokens_details: z.object({ cached_tokens: count.nullish() }).nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: count.nullish() }).nullish(),
  cost: z.number().nonnegative().nullish(),
})
const deltaSchema = z.looseObject({
  content: z.string().nullish(),
  refusal: z.string().nullish(),
})
const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        index: z.int().nonnegative().nullish(),
        error: z.unknown().optional(),
        delta: deltaSchema.nullish(),
        message: deltaSchema.nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .optional(),
  usage: usageSchema.nullish(),
})

// Preserve the shortest pending suffix that could be part of a split marker.
function prefixLength(value: string, markers: string[]) {
  let keep = 0
  for (const marker of markers) {
    for (let i = Math.min(value.length, marker.length - 1); i > keep; i--) {
      if (value.endsWith(marker.slice(0, i))) {
        keep = i
        break
      }
    }
  }
  return keep
}

class SafeText {
  private tail = ''
  constructor(private secrets: string[]) {}

  feed(text: string, final = false) {
    let safe = this.tail + text
    for (const value of this.secrets) safe = safe.replaceAll(value, '•••')
    const size = final ? 0 : prefixLength(safe, this.secrets)
    this.tail = size ? safe.slice(-size) : ''
    return safe.slice(0, safe.length - size)
  }
}

export async function* decodeEvents(
  items: AsyncIterable<unknown>,
  fields: string[],
  credentials: Credentials,
  think: boolean,
  received: () => void,
  observe?: (kind: 'delta' | 'refusal') => void,
): AsyncGenerator<StreamEvent> {
  let finished = ''
  let hasOutput = false
  let reasoning = false
  let tail = ''
  const secrets = secretValues(credentials)
  const textFilter = new SafeText(secrets)
  const reasoningFilter = new SafeText(secrets)
  function* content(text: string, final = false): Generator<StreamEvent> {
    let pending = tail + text
    tail = ''
    while (pending) {
      const marker = reasoning ? '</think>' : '<think>'
      const index = think ? pending.indexOf(marker) : -1
      const keep = think && index < 0 && !final ? prefixLength(pending, [marker]) : 0
      const part = pending.slice(0, index < 0 ? pending.length - keep : index)
      if (part) yield { type: reasoning ? 'reasoning_delta' : 'text_delta', text: part }
      if (index < 0) {
        if (keep) tail = pending.slice(-keep)
        break
      }
      reasoning = !reasoning
      pending = pending.slice(index + marker.length)
    }
  }
  let failure: unknown
  try {
    for await (const item of items) {
      if (item === '[DONE]') {
        finished ||= 'done'
        break
      }
      if (item && typeof item === 'object' && 'error' in item && item.error) {
        throw remoteError(200, item, credentials)
      }
      const result = responseSchema.safeParse(item)
      if (!result.success) throw new ProviderError('protocol', 'Chat Completions')
      const { choices, usage } = result.data
      // Metadata-only chunks may precede the first token. The chat displays one
      // completion, so never append other interleaved choices to its text.
      if (!usage && !choices) throw new ProviderError('protocol', 'choices')
      const choice = choices?.find((entry) => (entry.index ?? 0) === 0)
      received()
      // Count wire deltas before think-tag parsing or redaction can split a single JSON response.
      const delta = choice?.delta ?? choice?.message
      if (observe && choice?.delta?.content?.trim()) observe('delta')
      if (delta?.refusal) observe?.('refusal')
      if (delta) {
        const raw = fields.map((name) => delta[name]).find((value) => typeof value === 'string' && value)
        if (typeof raw === 'string') {
          hasOutput = true
          const text = reasoningFilter.feed(raw)
          if (text) yield { type: 'reasoning_delta', text }
        }
        const answer = delta.content || delta.refusal
        if (answer) {
          hasOutput = true
          yield* content(textFilter.feed(answer))
        }
      }
      if (usage) {
        yield {
          type: 'usage',
          input: usage.prompt_tokens ?? undefined,
          output: usage.completion_tokens ?? undefined,
          reasoning: usage.completion_tokens_details?.reasoning_tokens ?? undefined,
          cached: usage.prompt_tokens_details?.cached_tokens ?? undefined,
          cost: usage.cost ?? undefined,
        }
      }
      if (choice?.error) throw remoteError(200, choice, credentials)
      if (choice?.finish_reason === 'error') throw new ProviderError('protocol', 'finish_reason: error')
      if (choice?.finish_reason) finished = choice.finish_reason
      else if (choice?.message) finished = 'stop'
    }
  } catch (error) {
    failure = error
  }
  const remaining = reasoningFilter.feed('', true)
  if (remaining) yield { type: 'reasoning_delta', text: remaining }
  yield* content(textFilter.feed('', true), true)
  if (failure) throw failure
  if (!finished) throw new ProviderError('interrupted', 'EOF')
  const reason = redact(finished, credentials).slice(0, 128)
  if (!hasOutput) throw new ProviderError('protocol', 'Empty completion: ' + reason)
  yield { type: 'finish', reason }
}
