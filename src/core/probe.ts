import { randomInt } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import type { Credentials, Model, ProbeKind, ProbeResult, Provider } from '../shared/types'
import { classifyError, ProviderError } from './errors'
import { stream } from './network'

const palette = [
  ['red', 0xff0000],
  ['green', 0x00ff00],
  ['blue', 0x0000ff],
  ['yellow', 0xffff00],
  ['black', 0x000000],
  ['white', 0xffffff],
] as const

function chunk(tag: string, data: Buffer) {
  const result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length)
  result.write(tag, 4, 'ascii')
  data.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

// Independent of the user's files. Never include the expected order in the prompt.
function stripes() {
  const remaining = [...palette]
  const colors = Array.from({ length: 4 }, () => remaining.splice(randomInt(remaining.length), 1)[0])
  const header = Buffer.alloc(13)
  header.writeUInt32BE(256, 0)
  header.writeUInt32BE(128, 4)
  header[8] = 8
  header[9] = 2 // 8-bit RGB
  const row = Buffer.alloc(1 + 256 * 3) // no scanline filter
  for (let x = 0; x < 256; x++) row.writeUIntBE(colors[Math.floor(x / 64)][1], 1 + x * 3, 3)
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array(128).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return {
    url: 'data:image/png;base64,' + png.toString('base64'),
    answer: colors.map(([name]) => name).join(' '),
  }
}

function unsupported(kind: ProbeKind, detail: string, param?: string) {
  // An invalid budget, credential or request format says nothing about the feature.
  if (!/unsupported|not supported|does not support/i.test(detail)) return false
  if (/max_tokens|max_completion_tokens|stream_options|image size|image format/i.test(detail)) return false
  const evidence = [param, detail].join(' ')
  if (kind === 'visionInput') return /\b(images?|image_url|vision|image input)\b/i.test(evidence)
  if (kind === 'reasoning') return /\breasoning(_effort)?\b/i.test(evidence)
  if (kind === 'streaming') return /\bstream(ing)?\b/i.test(evidence)
  return false
}

export async function probeModel(
  provider: Provider,
  model: Model,
  credentials: Credentials,
  kind: ProbeKind,
  signal: AbortSignal,
  effort = 'medium',
): Promise<ProbeResult> {
  if (model.providerId !== provider.id || model.disabled.includes(provider.maxField))
    throw new ProviderError('bad_request', 'Model or output limit')
  if (kind === 'reasoning' && model.disabled.includes('reasoning_effort'))
    throw new ProviderError('bad_request', 'reasoning_effort')

  const image = kind === 'visionInput' ? stripes() : undefined
  const content = image
    ? [
        {
          type: 'text',
          text: 'Name the four stripe colors from left to right. Reply in English with only four color words.',
        },
        { type: 'image_url', image_url: { url: image.url } },
      ]
    : kind === 'reasoning'
      ? 'What is 27 times 19? Reply with the number only.'
      : 'Count from one to five in English.'
  const maxOutput = model.manual.maxOutputTokens ?? model.api.maxOutputTokens ?? Infinity
  const body = {
    model: model.apiId,
    stream: kind === 'streaming',
    [provider.maxField]: Math.min(maxOutput, kind === 'reasoning' ? 128 : 64),
    messages: [{ role: 'user', content }],
    reasoning_effort: kind === 'reasoning' ? effort : undefined,
  }
  let refused = false
  let deltas = 0
  let answer = ''
  let reasoning = false
  const profile = {
    ...provider,
    reasoningFields: provider.reasoningFields.filter((field) => field !== 'content' && field !== 'refusal'),
  }
  try {
    const events = stream(profile, credentials, body, signal, model.think, (frame) => {
      if (frame === 'refusal') refused = true
      else deltas++
    })
    for await (const event of events) {
      if (event.type === 'text_delta' && answer.length < 1024) answer += event.text.slice(0, 1024)
      if (event.type === 'reasoning_delta' && event.text.trim()) reasoning = true
      if (event.type === 'usage' && (event.reasoning ?? 0) > 0) reasoning = true
    }
  } catch (error) {
    const problem = classifyError(error)
    if (problem.kind === 'bad_request' && unsupported(kind, problem.detail, problem.param))
      return { support: 'no', reason: 'unsupported' }
    // Third-party response bodies can echo sensitive data. The UI only needs the category.
    throw new ProviderError(problem.kind, 'Probe')
  }
  if (refused) return { support: 'unknown', reason: 'inconclusive' }
  if (kind === 'reasoning' && (!reasoning || effort === 'none'))
    return { support: 'unknown', reason: 'accepted' }
  if (
    (kind !== 'reasoning' && !answer.trim()) ||
    (kind === 'streaming' && deltas < 2) ||
    (image &&
      answer
        .toLowerCase()
        .replace(/[^a-z]+/g, ' ')
        .trim() !== image.answer)
  )
    return { support: 'unknown', reason: 'inconclusive' }
  return { support: 'yes', reason: 'verified' }
}
