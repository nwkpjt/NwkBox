import * as http from 'node:http'
import * as https from 'node:https'
import { searchQueryLimit, validSearchEndpoint, validSourceUrl } from '../shared/search'
import type { WebSource } from '../shared/types'
import { ProviderError } from './errors'

const maxBytes = 1024 * 1024

function plain(value: unknown, limit: number) {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/<\/?[a-z][^<>]{0,256}>/gi, '')
    .replace(/[\s\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .trim()
  return text.slice(0, limit).replace(/[\ud800-\udbff]$/, '')
}

function sources(data: unknown): WebSource[] {
  if (!data || typeof data !== 'object' || !('results' in data) || !Array.isArray(data.results))
    throw new ProviderError('search_failed', 'JSON')
  const hits: WebSource[] = []
  const seen = new Set<string>()
  for (const item of data.results) {
    if (!item || typeof item.url !== 'string' || !validSourceUrl(item.url)) continue
    const url = new URL(item.url)
    const key = url.href.split('#')[0]
    if (seen.has(key)) continue
    seen.add(key)
    hits.push({
      url: url.href,
      title: plain(item.title, 180) || url.hostname.slice(0, 180),
      snippet: plain(item.content, 500) || plain(item.snippet, 500),
    })
    if (hits.length === 5) break
  }
  if (!hits.length) throw new ProviderError('search_empty', 'No sources')
  return hits
}

// This is a separate, credential-free request to the configured SearXNG instance.
// Node's HTTP client does not follow redirects. Never fetch the returned pages.
export async function webSearch(endpoint: string, query: string, signal: AbortSignal): Promise<WebSource[]> {
  const text = query.trim()
  if (!validSearchEndpoint(endpoint) || !text || text.length > searchQueryLimit)
    throw new ProviderError('search_config', 'Search')
  const url = new URL(endpoint)
  const base = url.pathname.replace(/\/+$/, '')
  url.pathname = base.endsWith('/search') ? base : base + '/search'
  url.searchParams.set('q', text)
  url.searchParams.set('format', 'json')
  const timeout = AbortSignal.timeout(15000)
  const combined = AbortSignal.any([signal, timeout])
  let response: http.IncomingMessage | undefined
  try {
    combined.throwIfAborted()
    const transport = url.protocol === 'https:' ? https : http
    response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      transport
        .get(url, { agent: false, headers: { Accept: 'application/json' }, signal: combined }, resolve)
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
    return sources(JSON.parse(json))
  } catch (error) {
    if (signal.aborted) throw new ProviderError('aborted', 'AbortError')
    if (timeout.aborted) throw new ProviderError('search_timeout', 'Timeout')
    if (error instanceof ProviderError) throw error
    throw new ProviderError('search_failed', 'Search')
  } finally {
    response?.destroy()
  }
}
