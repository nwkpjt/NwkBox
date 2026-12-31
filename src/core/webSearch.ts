import * as http from 'node:http'
import https from 'node:https'
import {
  builtInSearch,
  defaultSearch,
  searchQueryLimit,
  validSearchEndpoint,
  validSourceUrl,
} from '../shared/search'
import type { WebSource } from '../shared/types'
import { ProviderError } from './errors'

const maxBytes = 1024 * 1024
const maxHits = 5

function plain(value: unknown, limit: number) {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/<\/?[a-z][^<>]{0,256}>/gi, '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replace(/[\s\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .trim()
  return text.slice(0, limit).replace(/[\ud800-\udbff]$/, '')
}

function preferSnippets(a: WebSource, b: WebSource) {
  return Number(!!b.snippet) - Number(!!a.snippet)
}

// Rank only the final shortlist. Preserve source diversity and service order on ties.
function rankTopics(hits: WebSource[], query: string) {
  const words = (s: string) =>
    s
      .normalize('NFC')
      .toLowerCase()
      .replaceAll('\u0301', '')
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(' ') ?? ''
  const question = words(query)
  function score(hit: WebSource) {
    if (!hit.snippet) return 0
    const title = words(hit.title)
    if (title && title === question) return 3
    if (title.length >= 5 && (' ' + question + ' ').includes(' ' + title + ' ')) return 2
    return 1
  }
  return hits.sort((a, b) => score(b) - score(a))
}

function unique(items: WebSource[]): WebSource[] {
  const hits: WebSource[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const key = item.url.split('#')[0]
    if (seen.has(key)) continue
    seen.add(key)
    hits.push(item)
    if (hits.length === maxHits) break
  }
  return hits
}

function highlightedText(parts: unknown) {
  if (!Array.isArray(parts)) return ''
  return parts.map((part) => (typeof part?.value === 'string' ? part.value : '')).join('')
}

type Engine = 'searxng' | 'mwmbl' | 'wikipedia'

function resultItems(engine: Engine, data: unknown) {
  if (engine === 'mwmbl') return data
  if (!data || typeof data !== 'object') return
  if (engine === 'wikipedia' && 'pages' in data) return data.pages
  if (engine === 'searxng' && 'results' in data) return data.results
}

function sources(data: unknown, engine: Engine, origin: string): WebSource[] {
  const items = resultItems(engine, data)
  if (!Array.isArray(items)) throw new ProviderError('search_failed', 'JSON')
  const hits: WebSource[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    let href = item.url
    let title = item.title
    let snippet = plain(item.content, 500) || plain(item.snippet, 500)
    if (engine === 'wikipedia') {
      if (typeof item.key !== 'string' || !item.key || item.key === '.' || item.key === '..') continue
      href = origin + '/wiki/' + encodeURIComponent(item.key)
      snippet = plain(item.excerpt, 500)
    } else if (engine === 'mwmbl') {
      title = highlightedText(item.title)
      snippet = plain(highlightedText(item.extract), 500)
    }
    if (typeof href !== 'string' || !validSourceUrl(href)) continue
    const url = new URL(href)
    // Public providers should never suggest opening local names or literal IPs.
    const host = url.hostname.replace(/\.$/, '')
    if (engine === 'mwmbl' && (!host.includes('.') || /\.(local|localhost|\d+)$/i.test(host))) continue
    hits.push({
      url: url.href,
      title: plain(title, 180) || url.hostname.slice(0, 180),
      snippet,
    })
  }
  if (engine === 'mwmbl') {
    // Prefer evidence over bare links, and avoid filling all five slots with one site.
    hits.sort(preferSnippets)
    const hosts = new Set<string>()
    const first: WebSource[] = []
    const rest: WebSource[] = []
    for (const hit of hits) {
      const host = new URL(hit.url).hostname
      if (hosts.has(host) || !hit.snippet) rest.push(hit)
      else first.push(hit)
      hosts.add(host)
    }
    return unique([...first, ...rest])
  }
  return unique(hits)
}

// No cookies, model credentials, redirects or downloads of the returned pages.
// Only the public API calls use the system's HTTPS proxy environment.
async function lookup(engine: Engine, url: URL, signal: AbortSignal): Promise<WebSource[]> {
  signal.throwIfAborted()
  const agent = engine === 'searxng' ? false : new https.Agent({ proxyEnv: process.env, keepAlive: false })
  let response: http.IncomingMessage | undefined
  try {
    const transport = url.protocol === 'https:' ? https : http
    response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      transport
        .get(
          url,
          {
            agent,
            headers: {
              Accept: 'application/json',
              'User-Agent': 'NwkBox/1.0 (https://github.com/nwkpjt/NwkBox)',
            },
            signal,
          },
          resolve,
        )
        .once('error', reject)
    })
    if (response.statusCode !== 200) throw new ProviderError('search_failed', 'HTTP ' + response.statusCode)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > maxBytes) throw new ProviderError('search_failed', 'Response size')
      chunks.push(chunk)
    }
    const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    return sources(JSON.parse(json), engine, url.origin)
  } finally {
    response?.destroy()
    if (agent) agent.destroy()
  }
}

async function search(endpoint: string, text: string, signal: AbortSignal) {
  if (!builtInSearch(endpoint)) {
    const url = new URL(endpoint)
    const base = url.pathname.replace(/\/+$/, '')
    url.pathname = base.endsWith('/search') ? base : base + '/search'
    url.searchParams.set('q', text)
    url.searchParams.set('format', 'json')
    return lookup('searxng', url, signal)
  }
  const url = new URL('https://api.mwmbl.org/search/')
  url.searchParams.set('s', text)
  if (endpoint !== defaultSearch) return rankTopics(await lookup('mwmbl', url, signal), text)

  const lang = /\p{Script=Cyrillic}/u.test(text) ? 'ru' : 'en'
  const wiki = new URL('https://' + lang + '.wikipedia.org/w/rest.php/v1/search/page')
  wiki.searchParams.set('limit', String(maxHits))
  wiki.searchParams.set('q', text)
  const [web, encyclopedia] = await Promise.allSettled([
    lookup('mwmbl', url, signal),
    lookup('wikipedia', wiki, signal),
  ])
  const pages = encyclopedia.status === 'fulfilled' ? encyclopedia.value : []
  const links = web.status === 'fulfilled' ? web.value : []
  // Reserve a spot for the first article. Either service can answer alone.
  const ranked = [...links.slice(0, 1), ...pages.slice(0, 1), ...links.slice(1), ...pages.slice(1)]
  ranked.sort(preferSnippets)
  const hits = unique(ranked)
  if (!hits.length && (web.status === 'rejected' || encyclopedia.status === 'rejected'))
    throw new ProviderError('search_failed', 'Search')
  return rankTopics(hits, text)
}

export async function webSearch(endpoint: string, query: string, signal: AbortSignal): Promise<WebSource[]> {
  const text = query.trim()
  if (!validSearchEndpoint(endpoint) || !text || text.length > searchQueryLimit)
    throw new ProviderError('search_config', 'Search')
  const timeout = AbortSignal.timeout(15000)
  try {
    const hits = await search(endpoint, text, AbortSignal.any([signal, timeout]))
    signal.throwIfAborted()
    if (!hits.length) throw new ProviderError('search_empty', 'No sources')
    return hits
  } catch (error) {
    if (signal.aborted) throw new ProviderError('aborted', 'AbortError')
    if (timeout.aborted) throw new ProviderError('search_timeout', 'Timeout')
    if (error instanceof ProviderError) throw error
    throw new ProviderError('search_failed', 'Search')
  }
}
