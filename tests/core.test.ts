import { visionParts } from '../src/core/upload'
import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { buildRequest, classifyError, listModels, stream, validateProvider } from '../src/core'
import { decodeEvents, parseSSE } from '../src/core/sse'
import type { Model, Provider, Message } from '../src/shared/types'

const profile: Provider = {
  id: 'p',
  name: 'Test',
  baseUrl: 'http://localhost:9090/api',
  modelsPath: '/models',
  maxField: 'max_tokens',
  includeUsage: false,
  reasoningFields: ['reasoning_content', 'reasoning'],
  connectTimeout: 5,
  firstTimeout: 5,
  idleTimeout: 5,
  allowHttp: false,
}
const model: Model = {
  id: 'm',
  providerId: 'p',
  apiId: 'wire-model',
  name: 'Alias',
  group: '',
  favorite: false,
  missing: false,
  api: {},
  manual: {},
  params: {},
  think: false,
  disabled: [],
}
const message: Message = {
  id: 'id',
  chatId: 'chat',
  role: 'user',
  text: 'hello',
  reasoning: '',
  attachments: [],
  status: 'completed',
  createdAt: '',
  excluded: false,
}
const credentials = { key: 'test-key', headers: { 'x-local': 'header-secret' } }
const signal = new AbortController().signal

let server: Server
async function serve(listener: RequestListener): Promise<Provider> {
  server = createServer(listener)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server')
  return { ...profile, baseUrl: 'http://127.0.0.1:' + address.port + '/api' }
}

afterEach(() => {
  server?.closeAllConnections()
  server?.close()
})

async function collect<T>(iter: AsyncIterable<T>) {
  const values = []
  for await (const value of iter) values.push(value)
  return values
}

async function* pieces(text: string) {
  for (const byte of Buffer.from(text)) yield Uint8Array.of(byte)
}

function event(text: string) {
  return 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'
}

describe('SSE', () => {
  it('reassembles UTF-8, split CRLF, heartbeat and multi-line data', async () => {
    const raw = ':ping\r\n\r\ndata: {"a":\r\ndata: "привет 🐈"}\r\n\r\ndata: [DONE]\r\n\r\n'
    expect(await collect(parseSSE(pieces(raw)))).toEqual([{ a: 'привет 🐈' }, '[DONE]'])
  })
  it('dispatches complete CR-only events before waiting for another packet', async () => {
    async function* packets() {
      yield Buffer.from('data: [DONE]\r\r')
      throw new Error('Unexpected read after [DONE]')
    }
    expect((await parseSSE(packets()).next()).value).toBe('[DONE]')
  })
  it('rejects malformed JSON', async () => {
    await expect(collect(parseSSE(pieces('data: {\n\n')))).rejects.toMatchObject({ kind: 'protocol' })
  })
  it('handles split think markers, optional usage and split credentials', async () => {
    const input =
      ['<thi', 'nk>x</th', 'ink>test-', 'key ok'].map(event).join('') +
      'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens_details":{"reasoning_tokens":3}}}\n\ndata: [DONE]\n\n'
    const events = await collect(decodeEvents(parseSSE(pieces(input)), [], credentials, true, () => {}))
    expect(events).toMatchObject([
      { type: 'reasoning_delta', text: 'x' },
      { type: 'text_delta', text: '••• ok' },
      { type: 'usage', input: 9, reasoning: 3 },
      { type: 'finish', reason: 'done' },
    ])
  })
  it('does not interpret tags by default and accepts finish_reason without sentinel', async () => {
    const input = event('<think>ok') + 'data: {"choices":[{"finish_reason":"length"}]}\n\n'
    expect(await collect(decodeEvents(parseSSE(pieces(input)), [], credentials, false, () => {}))).toEqual([
      { type: 'text_delta', text: '<think>ok' },
      { type: 'finish', reason: 'length' },
    ])
  })
})

describe('requests', () => {
  it('uses only explicit options and honors exclusions', () => {
    const req = buildRequest(profile, model, {}, [message, { ...message, excluded: true }])
    expect(req.body).toEqual({
      model: 'wire-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    })
  })
  it('applies non-streaming and reasoning capabilities on model switch', () => {
    const provider = { ...profile, includeUsage: true }
    const params = { effort: 'high' }
    const next: Model = { ...model, apiId: 'next', api: { streaming: 'no', reasoning: 'no' } }
    expect(buildRequest(provider, model, params, [message]).body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      reasoning_effort: 'high',
    })
    expect(buildRequest(provider, next, params, [message]).body).toEqual({
      model: 'next',
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
    })
  })
  it('prioritizes manual capabilities, disables params and protects reserved fields', () => {
    const req = buildRequest(
      { ...profile, includeUsage: true, maxField: 'max_completion_tokens' },
      {
        ...model,
        disabled: ['temperature', 'model'],
        manual: { topP: 'no', reasoning: 'yes' },
        api: { reasoning: 'no', contextWindow: 8192 },
      },
      {
        temperature: 0,
        topP: 0.5,
        maxTokens: 20,
        effort: 'none',
        extra: { model: 'x', messages: [], stream: false, seed: 1, Authorization: 'secret', tools: [] },
      },
      [message],
    )
    expect(req.body).toEqual({
      model: 'wire-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 20,
      reasoning_effort: 'none',
      seed: 1,
    })
    expect(req).toMatchObject({ limit: 8192, output: 20 })
  })
  it('extracts text, accounts for images and requires explicit unknown vision consent', () => {
    const dataUrl = 'data:image/png;base64,eA=='
    const user = {
      ...message,
      attachments: [
        { id: 'a', name: 'x.md', mime: 'text/plain', size: 2, text: 'hi' },
        { id: 'b', name: 'y.png', mime: 'image/png', size: 1, dataUrl },
      ],
    }
    expect(() => buildRequest(profile, model, {}, [user])).toThrow('vision')
    expect(() =>
      buildRequest(profile, { ...model, manual: { visionInput: 'no' } }, {}, [user], true),
    ).toThrow('vision')
    const preview = buildRequest(profile, model, { system: 'spec' }, [user], true)
    expect(preview.body).toMatchObject({
      messages: [
        { role: 'system', content: 'spec' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'hello\n\n[x.md]\nhi' },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
    })
    expect(preview.estimate).toBeGreaterThan(1024)
    expect(preview.images).toBe(1)
    const summary = buildRequest(profile, model, { system: 'spec' }, [user], 'preview')
    expect(summary.estimate).toBe(preview.estimate)
    expect(JSON.stringify(summary.body)).not.toContain(dataUrl)
    expect(JSON.stringify(summary.body)).toContain('[image]')
    expect(preview.documents).toBeGreaterThan(0)
  })
  it.each([
    'ftp://localhost',
    'https://x:y@localhost',
    'https://x/#a',
    'http://example.org',
    'http://192.168.1.2',
    'http://localhost.example.org',
  ])('rejects %s', (baseUrl) => {
    expect(() => validateProvider({ ...profile, baseUrl })).toThrow()
  })
  it.each(['//bad.host/', 'https://bad.host', '/%2e%2e/models', '../models', '/ok?apikey=foo'])(
    'rejects models path %s',
    (modelsPath) => {
      expect(() => validateProvider({ ...profile, modelsPath })).toThrow()
    },
  )
  it('trims trailing slashes, preserves paths and respects explicit HTTP consent', () => {
    expect(
      validateProvider({ ...profile, baseUrl: ' http://192.168.44.1/api/// ', allowHttp: true }).baseUrl,
    ).toBe('http://192.168.44.1/api')
  })
})

describe('loopback integration', () => {
  it('sends headers and respects custom paths without inferring capabilities', async () => {
    let request
    const provider = await serve((req, res) => {
      request = [req.method, req.url, req.headers.authorization, req.headers['x-local']]
      res.end(
        JSON.stringify({
          data: [
            { id: 'vision-pro' },
            { id: 'b', context_length: 12000, capabilities: { visionInput: true } },
          ],
        }),
      )
    })
    expect(await listModels({ ...provider, modelsPath: 'custom/list' }, credentials, signal)).toEqual([
      { id: 'vision-pro', api: {} },
      { id: 'b', api: { visionInput: 'yes', contextWindow: 12000 } },
    ])
    expect(request).toEqual(['GET', '/api/custom/list', 'Bearer test-key', 'header-secret'])
  })
  it.each(['\uFEFF{"data":[{"id":"a"}]}', '{"error":null,"data":[{"id":"a"}]}'])(
    'accepts a valid model list with a UTF-8 BOM or null error (#%#)',
    async (response) => {
      const provider = await serve((_req, res) => res.end(response))
      expect(await listModels(provider, credentials, signal)).toEqual([{ id: 'a', api: {} }])
    },
  )
  it('rejects invalid UTF-8 instead of saving a corrupted model id', async () => {
    const provider = await serve((_req, res) => {
      res.write('{"data":[{"id":"')
      res.write(Buffer.from([0xff]))
      res.end('"}]}')
    })
    await expect(listModels(provider, credentials, signal)).rejects.toMatchObject({ kind: 'protocol' })
  })
  it('accepts metadata chunks and keeps one choice when streamed indices are interleaved', async () => {
    const chunks = [
      { choices: [], prompt_filter_results: [] },
      { choices: [{ index: 1, delta: { content: 'other' }, finish_reason: 'length' }] },
      { choices: [{ index: 0, delta: { reasoning_content: '', reasoning: 'analysis' } }] },
      { choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: 'stop' }] },
      { choices: [{ index: 1, delta: { content: 'other' } }] },
      { choices: [], usage: { completion_tokens: 5 } },
    ]
    const provider = await serve((_req, res) =>
      res.end(chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n'),
    )
    expect(await collect(stream(provider, credentials, {}, signal))).toMatchObject([
      { type: 'reasoning_delta', text: 'analysis' },
      { type: 'text_delta', text: 'answer' },
      { type: 'usage', output: 5 },
      { type: 'finish', reason: 'stop' },
    ])
  })
  it.each(['message', 'delta'])('displays a refusal in %s without leaking credentials', async (field) => {
    const raw = JSON.stringify({
      choices: [{ [field]: { content: null, refusal: 'Declined test-key' }, finish_reason: 'stop' }],
    })
    const provider = await serve((_req, res) => res.end(field === 'delta' ? 'data: ' + raw + '\n\n' : raw))
    expect(await collect(stream(provider, credentials, {}, signal))).toEqual([
      { type: 'text_delta', text: 'Declined •••' },
      { type: 'finish', reason: 'stop' },
    ])
  })
  it('preserves usage but rejects an empty completion', async () => {
    const provider = await serve((_req, res) =>
      res.end('data: {"choices":[],"usage":{"prompt_tokens":12}}\n\ndata: [DONE]\n\n'),
    )
    const iter = stream(provider, credentials, {}, signal)
    expect((await iter.next()).value).toMatchObject({ type: 'usage', input: 12 })
    await expect(iter.next()).rejects.toMatchObject({ kind: 'protocol' })
  })
  it('accepts ordinary JSON and custom reasoning fields', async () => {
    let request
    const provider = await serve(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      request = [req.method, req.url, JSON.parse(Buffer.concat(chunks).toString())]
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok', scratch: 'computation' } }] }))
    })
    const body = { model: 'example', stream: false }
    const values = await collect(
      stream({ ...provider, reasoningFields: ['scratch'] }, credentials, body, signal),
    )
    expect(request).toEqual(['POST', '/api/chat/completions', body])
    expect(values).toEqual([
      { type: 'reasoning_delta', text: 'computation' },
      { type: 'text_delta', text: 'ok' },
      { type: 'finish', reason: 'stop' },
    ])
  })
  it.each([
    [400, 'bad_request'],
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [429, 'rate_limit'],
    [503, 'server'],
  ] as const)('maps %i without retries or secrets', async (status, kind) => {
    let calls = 0
    const provider = await serve((_req, res) => {
      calls++
      res
        .writeHead(status)
        .end(JSON.stringify({ error: { message: 'test-key header-secret', param: 'top_p' } }))
    })
    const problem = await listModels(provider, credentials, signal).catch(classifyError)
    expect(problem).toMatchObject({ kind, param: 'top_p' })
    expect(JSON.stringify(problem)).not.toMatch(/test-key|header-secret/)
    expect(calls).toBe(1)
  })
  it('blocks redirects without second request', async () => {
    let calls = 0
    const provider = await serve((_req, res) => {
      calls++
      res.writeHead(307, { location: '/other' }).end()
    })
    await expect(listModels(provider, credentials, signal)).rejects.toMatchObject({ kind: 'protocol' })
    expect(calls).toBe(1)
  })
  it.each([
    ['', 'interrupted'],
    ['data: {"choices":[{"finish_reason":"error"}]}\n\n', 'protocol'],
    ['data: {"choices":[{"error":{"message":"insufficient_quota"}}]}\n\n', 'quota'],
    ['data: {"error":{"message":"insufficient_quota"}}\n\n', 'quota'],
  ])('keeps partial output on terminal failure %s', async (trailer, kind) => {
    const provider = await serve((_req, res) =>
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(event('partial') + trailer),
    )
    const iter = stream(provider, credentials, {}, signal)
    expect((await iter.next()).value).toEqual({ type: 'text_delta', text: 'partial' })
    await expect(iter.next()).rejects.toMatchObject({ kind })
  })
  it('flushes partial secret-prefix matches even when the stream breaks', async () => {
    const provider = await serve((_req, res) =>
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(event('part') + 'data: {}}\n\n'),
    )
    const received: string[] = []
    const read = async () => {
      for await (const item of stream(provider, credentials, {}, signal)) {
        if (item.type === 'text_delta') received.push(item.text)
      }
    }
    await expect(read()).rejects.toMatchObject({ kind: 'protocol' })
    expect(received.join('')).toBe('part')
  })
  it('expires first event deadline', async () => {
    const provider = await serve(() => {})
    await expect(
      collect(stream({ ...provider, firstTimeout: 0.1 }, credentials, {}, signal)),
    ).rejects.toMatchObject({ kind: 'timeout' })
  })
  it.each(['aborted', 'timeout'])('handles %s after a token', async (kind) => {
    const provider = await serve((_req, res) =>
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(event('partial')),
    )
    const controller = new AbortController()
    const iter = stream({ ...provider, idleTimeout: 0.1 }, credentials, {}, controller.signal)
    expect((await iter.next()).value).toMatchObject({ text: 'partial' })
    if (kind === 'aborted') controller.abort()
    await expect(iter.next()).rejects.toMatchObject({ kind })
  })
})

it('honours the current effort list, including custom levels and explicit none', () => {
  const next = { ...model, api: { reasoningEfforts: ['low', 'high'] } }
  expect(buildRequest(profile, next, { effort: 'medium' }, [message]).body).not.toHaveProperty(
    'reasoning_effort',
  )
  const manual = { ...next, manual: { reasoningEfforts: ['none', 'research'] } }
  for (const effort of ['none', 'research'])
    expect(buildRequest(profile, manual, { effort }, [message]).body).toHaveProperty(
      'reasoning_effort',
      effort,
    )
  expect(buildRequest(profile, manual, { effort: 'low' }, [message]).body).not.toHaveProperty(
    'reasoning_effort',
  )
  expect(
    buildRequest(profile, { ...next, disabled: ['reasoning_effort'] }, { effort: 'high' }, [message]).body,
  ).not.toHaveProperty('reasoning_effort')
})

describe('large vision uploads', () => {
  const url = 'data:image/png;base64,' + 'A+/b'.repeat(32_768)
  const part = { type: 'image_url', image_url: { url } }
  const large = { model: 'test', messages: [{ role: 'user', content: Array(80).fill(part) }] }

  it('uses native JSON for small requests and never splices untrusted strings into the wire format', () => {
    expect(visionParts({ messages: [{ role: 'assistant', content: 'plain' }] })).toBeUndefined()
    for (const value of ['data:image/png;base64,AA==', url + '"', url + '\n', url + '\\', url + 'я']) {
      const unsafe = { image_url: { url: value } }
      const messages = [{ content: [unsafe] }]
      expect(visionParts({ messages })).toBeUndefined()
      const mixed = { messages: [{ content: [part, unsafe] }] }
      expect(visionParts(mixed)?.join('')).toBe(JSON.stringify(mixed))
    }
  })

  it('delivers exactly the original JSON with an explicit byte count to a slow reader', async () => {
    const first = { role: 'user', content: [{ type: 'text', text: '' }, part] }
    const body = {
      model: 'Atlas',
      stream: true,
      messages: [first, { role: 'assistant', content: 'Кириллица' }, ...large.messages],
      extra: { 'nested "key"': [true, false, null, 'a\nb', '😀', -2.1e-8] },
      unused: undefined,
    }
    // Put the first half of a surrogate pair at the end of a write block.
    first.content[0] = {
      type: 'text',
      text: 'x'.repeat(65535 - JSON.stringify(body).indexOf('"text":""') - 8) + '📎',
    }
    const expected = JSON.stringify(body)
    expect(expected.indexOf('📎')).toBe(65535)
    const chunks: Buffer[] = []
    let size: string | undefined
    let chunked: string | undefined
    const provider = await serve(async (req, res) => {
      size = req.headers['content-length']
      chunked = req.headers['transfer-encoding']
      await new Promise((resolve) => setTimeout(resolve, 40))
      for await (const chunk of req) chunks.push(chunk)
      res.end(event('received') + 'data: [DONE]\n\n')
    })
    await collect(stream(provider, credentials, body, signal))
    expect(size).toBe(String(Buffer.byteLength(expected)))
    expect(chunked).toBeUndefined()
    expect(Buffer.concat(chunks).equals(Buffer.from(expected))).toBe(true)
  })
  it.each(['timeout', 'aborted', 'network', 'rate_limit'])(
    'handles %s before the server reads the body',
    async (kind) => {
      const stop = new AbortController()
      let calls = 0
      const provider = await serve((req, res) => {
        calls++
        req.pause()
        if (kind === 'aborted') stop.abort()
        if (kind === 'network') req.socket.destroy()
        if (kind === 'rate_limit') {
          // Closing a socket with unread data can reset it on Windows before the
          // client sees the status. Send a complete, length-delimited response
          // and let the client (or afterEach) close the connection.
          const body = '{"error":{"message":"busy"}}'
          res.writeHead(429, { 'Content-Length': Buffer.byteLength(body) })
          res.write(body)
        }
      })
      const read = collect(
        stream({ ...provider, firstTimeout: kind === 'timeout' ? 0.3 : 5 }, credentials, large, stop.signal),
      )
      const expected = kind === 'rate_limit' ? { kind, detail: 'HTTP 429 busy' } : { kind }
      await expect(read).rejects.toMatchObject(expected)
      expect(calls).toBe(1)
    },
  )
})
