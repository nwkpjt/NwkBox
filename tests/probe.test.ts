import { once } from 'node:events'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { inflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { validateImage } from '../src/core/images'
import { probeModel } from '../src/core/probe'
import { schemas } from '../src/shared/schemas'
import type { Model, ProbeKind, Provider } from '../src/shared/types'

const model: Model = {
  id: 'a9090518-a133-4bb5-9924-b1125c2d7d30',
  providerId: 'fixture',
  apiId: 'remote-id',
  name: 'Local alias',
  group: '',
  favorite: false,
  missing: false,
  api: {},
  manual: { visionInput: 'no', reasoning: 'no', maxOutputTokens: 100 },
  params: { extra: { private: true }, system: 'never send this' },
  think: true,
  disabled: [],
}
const credentials = { key: 'local-secret', headers: {} }
const signal = new AbortController().signal
let server: Server
const calls: Record<string, unknown>[] = []

async function serve(
  handle: (res: ServerResponse, body: Record<string, unknown>) => void,
): Promise<Provider> {
  server = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const body = JSON.parse(text)
    calls.push(body)
    handle(res, body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected local TCP address')
  return {
    id: model.providerId,
    name: 'Local',
    baseUrl: 'http://127.0.0.1:' + addr.port + '/v1',
    modelsPath: '/models',
    maxField: 'max_completion_tokens',
    includeUsage: true,
    reasoningFields: ['reasoning_content'],
    connectTimeout: 3,
    firstTimeout: 3,
    idleTimeout: 3,
    allowHttp: false,
  }
}

afterEach(() => {
  calls.length = 0
  server?.closeAllConnections()
  server?.close()
})

function completion(content: string, tokens = 0, reasoning_content?: string) {
  return JSON.stringify({
    choices: [{ message: { content, reasoning_content }, finish_reason: 'stop' }],
    usage: { completion_tokens_details: { reasoning_tokens: tokens } },
  })
}

function frames(...parts: string[]) {
  return (
    parts
      .map((content) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
      .join('') + 'data: [DONE]\n\n'
  )
}

function probe(provider: Provider, kind: ProbeKind, effort?: string) {
  return probeModel(provider, model, credentials, kind, signal, effort)
}

describe('per-model capability checks', () => {
  it('accepts only a local model ID, a known capability and an optional effort over IPC', () => {
    const schema = schemas['models.probe'][0]
    const input = { id: model.id, kind: 'reasoning', effort: 'high' }
    expect(schema.safeParse(input).success).toBe(true)
    expect(schema.safeParse({ ...input, baseUrl: 'https://example.invalid' }).success).toBe(false)
    expect(schema.safeParse({ ...input, kind: 'unknown' }).success).toBe(false)
    expect(schema.safeParse({ ...input, effort: ' ' }).success).toBe(false)
  })

  it('sends only a synthetic prompt with bounded output, without model extras or previous chat data', async () => {
    const provider = await serve((res) => res.end(completion('one two three four five')))
    await expect(probe(provider, 'textInput')).resolves.toEqual({ support: 'yes', reason: 'verified' })
    expect(calls).toEqual([
      {
        model: 'remote-id',
        stream: false,
        max_completion_tokens: 64,
        messages: [{ role: 'user', content: 'Count from one to five in English.' }],
      },
    ])
    for (const disabled of ['max_completion_tokens', 'reasoning_effort']) {
      await expect(
        probeModel(provider, { ...model, disabled: [disabled] }, credentials, 'reasoning', signal),
      ).rejects.toMatchObject({ kind: 'bad_request' })
    }
    expect(calls).toHaveLength(1)
  })

  it('requires two actual content deltas even if a single provider answer is split by think markers', async () => {
    const replies = [
      completion('one<think>x</think>two'),
      frames('one<think>x</think>two'),
      frames('one', 'two'),
    ]
    const provider = await serve((res) => res.end(replies.shift()))
    for (const support of ['unknown', 'unknown', 'yes']) {
      await expect(probe(provider, 'streaming')).resolves.toMatchObject({ support })
    }
    expect(calls.every((body) => body.stream === true)).toBe(true)
  })

  it('does not confuse a refusal or the content field with evidence of a capability', async () => {
    const replies = [JSON.stringify({ choices: [{ message: { refusal: 'Declined' } }] }), completion('513')]
    const provider = await serve((res) => res.end(replies.shift()))
    await expect(probe(provider, 'textInput')).resolves.toMatchObject({ reason: 'inconclusive' })
    await expect(
      probe({ ...provider, reasoningFields: ['content'] }, 'reasoning', 'high'),
    ).resolves.toMatchObject({ reason: 'accepted' })
  })

  it('requires observable reasoning and distinguishes accepted effort from confirmed output', async () => {
    const replies = [
      completion('513'),
      completion('513', 4),
      completion('513', 0, 'detail'),
      completion('513', 4),
    ]
    const provider = await serve((res) => res.end(replies.shift()))
    for (const [effort, reason] of [
      ['high', 'accepted'],
      ['high', 'verified'],
      ['custom', 'verified'],
      ['none', 'accepted'],
    ]) {
      await expect(probe(provider, 'reasoning', effort)).resolves.toMatchObject({ reason })
      expect(calls.at(-1)).toMatchObject({ reasoning_effort: effort, max_completion_tokens: 100 })
    }
    expect(model.manual.reasoning).toBe('no')
  })

  it('sends a real synthetic PNG and verifies its pixels instead of accepting any HTTP success', async () => {
    const image = z.object({
      messages: z.array(
        z.object({
          content: z.tuple([
            z.object({ text: z.string() }),
            z.object({ image_url: z.object({ url: z.string() }) }),
          ]),
        }),
      ),
    })
    let png: Buffer | undefined
    const provider = await serve((res, body) => {
      const { content } = image.parse(body).messages[0]
      png = Buffer.from(content[1].image_url.url.split(',')[1], 'base64')
      const raw = inflateSync(png.subarray(41, -16))
      const labels = new Map([
        [0xff0000, 'red'],
        [0x00ff00, 'green'],
        [0x0000ff, 'blue'],
        [0xffff00, 'yellow'],
        [0, 'black'],
        [0xffffff, 'white'],
      ])
      const colors = [32, 96, 160, 224].map((x) => labels.get(raw.readUIntBE(1 + 3 * x, 3)))
      res.end(completion(calls.length === 1 ? 'image received' : colors.join(', ').toUpperCase() + '.'))
    })
    await expect(probe(provider, 'visionInput')).resolves.toEqual({
      support: 'unknown',
      reason: 'inconclusive',
    })
    await expect(probe(provider, 'visionInput')).resolves.toEqual({ support: 'yes', reason: 'verified' })
    expect(validateImage(png!)).toBe('image/png')
    expect(model.manual.visionInput).toBe('no')
  })

  it('distinguishes explicit rejection from auth, rate limit and unrelated request failures', async () => {
    const failures: [number, string][] = [
      [400, 'This model does not support images'],
      [401, 'local-secret'],
      [429, 'busy'],
      [400, 'unsupported token limit'],
    ]
    const provider = await serve((res) => {
      const [status, message] = failures.shift()!
      res.writeHead(status).end(JSON.stringify({ error: { message } }))
    })
    await expect(probe(provider, 'visionInput')).resolves.toEqual({ support: 'no', reason: 'unsupported' })
    for (const kind of ['auth', 'rate_limit', 'bad_request']) {
      await expect(probe(provider, 'visionInput')).rejects.toMatchObject({ kind, detail: 'Probe' })
    }
  })

  it('aborts while waiting without issuing any retry', async () => {
    const stop = new AbortController()
    const provider = await serve(() => stop.abort())
    await expect(probeModel(provider, model, credentials, 'textInput', stop.signal)).rejects.toMatchObject({
      kind: 'aborted',
    })
    expect(calls).toHaveLength(1)
  })
})
