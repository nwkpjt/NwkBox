import { once } from 'node:events'
import { createServer, type RequestListener, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { webSearch } from '../src/core/webSearch'
import { searchQueryLimit, validSearchEndpoint, validSourceUrl } from '../src/shared/search'

const idle = new AbortController().signal
let server: Server | undefined

async function serve(handler: RequestListener) {
  server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing address')
  return 'http://127.0.0.1:' + address.port
}

afterEach(() => {
  vi.restoreAllMocks()
  server?.closeAllConnections()
  server?.close()
})

describe('web search', () => {
  it('permits HTTPS and loopback, but no credentials or prefilled query parameters', () => {
    for (const value of ['https://search.example/path', 'http://[::1]:8080', 'http://localhost:8081/']) {
      expect(validSearchEndpoint(value)).toBe(true)
    }
    for (const value of [
      'http://example.com',
      'http://127.0.0.1.example',
      'https://u:p@example.org',
      'https://example.org/?q=other',
      'https://example.org/#',
      'file:///search',
      'https://',
      'https://bad host',
      'https://search.example/\nsecret',
    ])
      expect(validSearchEndpoint(value)).toBe(false)
    expect(validSourceUrl('http://example.org/page?x=1#fragment')).toBe(true)
    expect(validSourceUrl('https://example.org/' + 'я'.repeat(500))).toBe(false)
  })

  it('sends only the current query to a subpath, limits and normalizes the result set', async () => {
    const calls: { path?: string; method?: string; auth?: string; cookie?: string }[] = []
    const base = await serve((req, res) => {
      calls.push({
        path: req.url,
        method: req.method,
        auth: req.headers.authorization,
        cookie: req.headers.cookie,
      })
      res.end(
        JSON.stringify({
          results: [
            null,
            { url: 42 },
            { url: 'file:///x' },
            { url: 'https://name@host.example' },
            { url: 'https://one.example', title: '  <b>One</b>   page ', content: 'a\tb\n c' },
            { url: 'https://one.example/#section', title: 'Duplicate' },
            { url: 'https://two.example', snippet: 'alternate' },
            ...Array.from({ length: 7 }, (_, i) => ({
              url: 'https://example.org/' + i,
              title: 'T'.repeat(180) + 'more',
              content: 'x'.repeat(499) + '😀',
            })),
          ],
        }),
      )
    })
    const query = 'ёлка & снег? #1'
    const hits = await webSearch(base + '/sub/', query, idle)
    expect(hits).toHaveLength(5)
    expect(hits[0]).toEqual({ title: 'One page', url: 'https://one.example/', snippet: 'a b c' })
    expect(hits[1]).toEqual({ title: 'two.example', url: 'https://two.example/', snippet: 'alternate' })
    expect(hits[2].title).toHaveLength(180)
    expect(hits[2].snippet).toBe('x'.repeat(499))
    await webSearch(base + '/sub/search/', query, idle)
    const expected = {
      method: 'GET',
      auth: undefined,
      cookie: undefined,
      path: '/sub/search?' + new URLSearchParams({ q: query, format: 'json' }),
    }
    expect(calls).toEqual([expected, expected])
  })

  it('rejects invalid inputs and pre-cancelled requests locally', async () => {
    let calls = 0
    const base = await serve((_, res) => {
      calls++
      res.end()
    })
    for (const query of [' ', 'x'.repeat(searchQueryLimit + 1)]) {
      await expect(webSearch(base, query, idle)).rejects.toMatchObject({ kind: 'search_config' })
    }
    await expect(webSearch(base + '?key=private', 'word', idle)).rejects.toMatchObject({
      kind: 'search_config',
    })
    await expect(webSearch(base, 'word', AbortSignal.abort())).rejects.toMatchObject({ kind: 'aborted' })
    expect(calls).toBe(0)
  })

  it('does not follow a redirect or expose its response', async () => {
    let calls = 0
    const base = await serve((_, res) => {
      calls++
      res.writeHead(302, { location: '/redirect' }).end('private')
    })
    await expect(webSearch(base, 'private', idle)).rejects.toMatchObject({
      kind: 'search_failed',
      detail: 'HTTP 302',
    })
    expect(calls).toBe(1)
  })

  it.each([
    ['empty', '{"results":[]}', 'search_empty'],
    ['malformed', '{"results":null}', 'search_failed'],
    ['HTML', '<html>private</html>', 'search_failed'],
    ['oversize', 'x'.repeat(1024 * 1024 + 1), 'search_failed'],
    ['invalid links', '{"results":[{"url":"javascript:alert(1)"}]}', 'search_empty'],
  ])('handles %s responses without leaking the query', async (_, body, kind) => {
    const base = await serve((_, res) => res.end(body))
    const error = await webSearch(base, 'private', idle).catch((error: unknown) => error)
    expect(error).toMatchObject({ kind })
    expect(String(error)).not.toContain('private')
  })

  it.each(['aborted', 'search_timeout'])('handles %s while reading a response', async (kind) => {
    const controller = new AbortController()
    if (kind === 'search_timeout') vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal)
    const base = await serve((_, res) => {
      res.write('{"results":[')
      setImmediate(() => controller.abort())
    })
    await expect(
      webSearch(base, 'word', kind === 'aborted' ? controller.signal : idle),
    ).rejects.toMatchObject({ kind })
  })
})
