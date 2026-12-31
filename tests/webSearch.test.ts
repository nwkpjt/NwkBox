import { once } from 'node:events'
import https from 'node:https'
import { createServer, get, type RequestListener, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { webSearch } from '../src/core/webSearch'
import { defaultSearch, searchQueryLimit, validSearchEndpoint, validSourceUrl } from '../src/shared/search'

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

// Replace HTTPS at the socket boundary. Keep both API requests on loopback.
async function publicApis(handler: RequestListener) {
  const base = await serve(handler)
  const calls: URL[] = []
  vi.spyOn(https, 'get').mockImplementation((value, options, callback) => {
    const url = new URL(value)
    calls.push(url)
    return get(
      base + url.pathname + url.search,
      {
        agent: false,
        signal: options.signal,
        headers: options.headers,
      },
      callback,
    )
  })
  return calls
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

describe('built-in web search', () => {
  const query = 'Что такое лёд & снег? #1'
  const article = { key: 'Водяной_лёд', title: 'Водяной лёд', excerpt: '<span>Лёд</span> — вода' }
  const result = {
    url: 'https://example.org/snow',
    title: [{ value: 'О ' }, { value: 'снеге', is_bold: true }],
    extract: [{ value: 'Вода ' }, { value: '<b>в атмосфере</b>' }],
  }

  it('only accepts the two known built-in IDs', () => {
    expect(validSearchEndpoint(defaultSearch)).toBe(true)
    expect(validSearchEndpoint('mwmbl')).toBe(true)
    expect(validSearchEndpoint('mwmbl+unknown')).toBe(false)
    expect(validSourceUrl(defaultSearch)).toBe(false)
  })

  it('sends one UTF-8 query per selected API, strips markup and caps unique links', async () => {
    const headers: unknown[] = []
    const calls = await publicApis((req, res) => {
      headers.push([req.method, req.headers.authorization, req.headers.cookie, req.headers.referer])
      res.end(
        JSON.stringify(
          req.url?.startsWith('/search/')
            ? [
                null,
                result,
                { ...result, url: result.url + '#dup' },
                ...Array.from({ length: 10 }, (_, i) => ({ ...result, url: result.url + i })),
              ]
            : { pages: [article] },
        ),
      )
    })
    const hits = await webSearch(defaultSearch, query, idle)
    expect(hits).toHaveLength(5)
    expect(hits[0]).toEqual({ url: result.url, title: 'О снеге', snippet: 'Вода в атмосфере' })
    expect(hits[1]).toEqual({
      url: 'https://ru.wikipedia.org/wiki/' + encodeURIComponent(article.key),
      title: article.title,
      snippet: 'Лёд — вода',
    })
    expect(hits[2].url).toBe(result.url + '0')
    expect(calls.map((url) => url.href)).toEqual([
      'https://api.mwmbl.org/search/?' + new URLSearchParams({ s: query }),
      'https://ru.wikipedia.org/w/rest.php/v1/search/page?' + new URLSearchParams({ limit: '5', q: query }),
    ])
    expect(headers).toEqual(Array(2).fill(['GET', undefined, undefined, undefined]))
  })

  it('prefers a topic in the question over unrelated titles sharing one word', async () => {
    await publicApis((req, res) =>
      res.end(
        JSON.stringify(
          req.url?.startsWith('/search/')
            ? [{ ...result, title: [{ value: 'Радуга рукоделия' }] }]
            : { pages: [{ key: 'Радуга', title: 'Радуга', excerpt: 'Оптическое явление' }] },
        ),
      ),
    )
    const hits = await webSearch(defaultSearch, 'Как образуется РАДУГА?', idle)
    expect(hits.map((h) => h.title)).toEqual(['Радуга', 'Радуга рукоделия'])
  })

  it('promotes exact titles with evidence while keeping bare links last', async () => {
    await publicApis((_, res) =>
      res.end(
        JSON.stringify([
          { ...result, title: [{ value: 'PR lookup | Electron Releases' }] },
          { ...result, url: 'https://release.example/', title: [{ value: 'Electron Releases' }] },
          { url: 'https://other.example/', title: [{ value: 'Electron Releases' }] },
        ]),
      ),
    )
    const hits = await webSearch('mwmbl', 'electron releases', idle)
    expect(hits.map((h) => h.url)).toEqual(['https://release.example/', result.url, 'https://other.example/'])
  })

  it('rejects non-web, local, credentialed and literal IP links from public search', async () => {
    await publicApis((_, res) =>
      res.end(
        JSON.stringify([
          { url: 'file:///private' },
          { url: 'http://localhost.:8080/private' },
          { url: 'http://127.1' },
          { url: 'http://[::1]/' },
          { url: 'https://user:password@example.org' },
          { url: 'javascript:alert(1)' },
        ]),
      ),
    )
    await expect(webSearch('mwmbl', query, idle)).rejects.toMatchObject({ kind: 'search_empty' })
  })

  it('never adds a second recipient to a single-service search, even with no results', async () => {
    const calls = await publicApis((_, res) => res.end('[]'))
    await expect(webSearch('mwmbl', query, idle)).rejects.toMatchObject({ kind: 'search_empty' })
    expect(calls.map((url) => url.hostname)).toEqual(['api.mwmbl.org'])
  })

  it('uses only the available answers and does not follow a blocked redirect', async () => {
    const calls = await publicApis((req, res) => {
      if (req.url?.startsWith('/search/')) res.writeHead(302, { location: '/blocked' }).end()
      else res.end(JSON.stringify({ pages: [{ key: '//evil.example?q=1#x', title: 'Test' }] }))
    })
    const hits = await webSearch(defaultSearch, 'test', idle)
    expect(calls).toHaveLength(2)
    expect(hits[0].url).toBe('https://en.wikipedia.org/wiki/%2F%2Fevil.example%3Fq%3D1%23x')
  })

  it('keeps web links when the encyclopedia response is malformed', async () => {
    await publicApis((req, res) => {
      res.end(req.url?.startsWith('/search/') ? JSON.stringify([result]) : '<html>blocked</html>')
    })
    expect(await webSearch(defaultSearch, query, idle)).toMatchObject([{ url: result.url }])
  })

  it('ranks unique hosts with snippets before repeated sites and bare links', async () => {
    const another = { ...result, url: 'https://example.net/post' }
    await publicApis((_, res) =>
      res.end(
        JSON.stringify([
          { url: 'https://missing.example/' },
          result,
          { ...result, url: result.url + '/2' },
          another,
        ]),
      ),
    )
    expect((await webSearch('mwmbl', query, idle)).map((hit) => hit.url)).toEqual([
      result.url,
      another.url,
      result.url + '/2',
      'https://missing.example/',
    ])
  })

  it('does not hide a failed search behind an empty response from the other service', async () => {
    await publicApis((req, res) => {
      if (req.url?.startsWith('/search/')) res.end('[]')
      else res.writeHead(429).end('secret')
    })
    await expect(webSearch(defaultSearch, query, idle)).rejects.toMatchObject({
      kind: 'search_failed',
      detail: 'Search',
    })
  })

  it('aborts both lookups without returning partial results', async () => {
    const controller = new AbortController()
    let open = 0
    let closed = 0
    await publicApis((_, res) => {
      res.on('close', () => closed++)
      res.write('[')
      if (++open === 2) controller.abort()
    })
    await expect(webSearch(defaultSearch, query, controller.signal)).rejects.toMatchObject({
      kind: 'aborted',
    })
    await vi.waitFor(() => expect(closed).toBe(2))
  })
})
