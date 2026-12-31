import type { Credentials, Problem } from '../shared/types'

export class ProviderError extends Error implements Problem {
  constructor(
    public kind: string,
    public detail: string,
    public param?: string,
  ) {
    super(detail)
  }
}

export function classifyError(error: unknown): Problem {
  if (error instanceof ProviderError) {
    const { kind, detail, param } = error
    return { kind, detail, param }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return { kind: 'aborted', detail: 'AbortError' }
  }
  // Never expose an exception message from the HTTP stack: it may contain headers.
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  if (/CERT|TLS|SSL|VERIFY|SELF_SIGNED/.test(code)) {
    return { kind: 'tls', detail: 'TLS' }
  }
  if (code === 'ETIMEDOUT') return { kind: 'timeout', detail: code }
  return { kind: 'network', detail: /^E[A-Z_]{2,30}$/.test(code) ? code : 'Network' }
}

export function secretValues(credentials: Credentials) {
  return [credentials.key, ...Object.values(credentials.headers)].filter(Boolean)
}

export function redact(text: string, credentials: Credentials) {
  for (const value of secretValues(credentials)) text = text.replaceAll(value, '•••')
  return text.replace(/Bearer\s+\S+/gi, 'Bearer •••')
}

const httpKinds: Record<number, string> = {
  400: 'bad_request',
  401: 'auth',
  403: 'forbidden',
  404: 'not_found',
  408: 'timeout',
  413: 'context_length',
  422: 'bad_request',
  429: 'rate_limit',
}

export function remoteError(status: number, data: unknown, credentials: Credentials) {
  const payload = data && typeof data === 'object' && 'error' in data ? data.error : data
  const record = payload && typeof payload === 'object' ? payload : {}
  const message =
    'message' in record && typeof record.message === 'string'
      ? record.message
      : typeof payload === 'string'
        ? payload
        : ''
  const code = 'code' in record ? String(record.code) : ''
  const param = 'param' in record && typeof record.param === 'string' ? record.param : ''
  let kind = httpKinds[status] ?? (status >= 500 ? 'server' : 'protocol')
  if (/insufficient_quota|exceeded.*quota|insufficient balance/i.test(code + message)) kind = 'quota'
  if (/context_length|maximum context length/i.test(code + message)) kind = 'context_length'
  const detail = 'HTTP ' + status + ' ' + redact(message, credentials).slice(0, 1024)
  const safeParam = /^[a-zA-Z][\w.]{0,63}$/.test(param) && redact(param, credentials) === param
  return new ProviderError(kind, detail.trim(), safeParam ? param : undefined)
}
