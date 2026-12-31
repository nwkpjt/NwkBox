import type { Capabilities, Model } from './types'

export const reserved =
  /^(?:model|messages|stream|stream_options|authorization|headers?|api[-_]?key|token|access_token|password|secret|tools?|tool_choice|functions?|function_call|__proto__|constructor|prototype|temperature|top_p|max_tokens|max_completion_tokens|reasoning_effort)$/i

// Keep the editor and the IPC boundary on the same rules without bundling the
// entire IPC schema into the renderer.
export function safeParameter(value: unknown, depth = 0): boolean {
  if (depth > 20) return false
  if (typeof value === 'number') return Number.isFinite(value)
  if (!value || typeof value !== 'object') return true
  return Object.entries(value).every(
    ([key, child]) =>
      !/^(?:.*[-_])?(?:authorization|headers?|api[-_]?key|token|password|secret|credentials|__proto__|constructor|prototype)$/i.test(
        key,
      ) && safeParameter(child, depth + 1),
  )
}

export type ExtraResult =
  | { ok: true; value: Record<string, unknown> | undefined }
  | { ok: false; reason: 'json' | 'unsupported' | 'size' | 'reserved' }

export function parseExtra(text: string): ExtraResult {
  if (!text.trim()) return { ok: true, value: undefined }
  try {
    const value = JSON.parse(text)
    if (!value || Array.isArray(value) || typeof value !== 'object') return { ok: false, reason: 'json' }
    if (!safeParameter(value)) return { ok: false, reason: 'unsupported' }
    if (Object.keys(value).some((key) => reserved.test(key))) return { ok: false, reason: 'reserved' }
    if (JSON.stringify(value).length > 65536) return { ok: false, reason: 'size' }
    return { ok: true, value }
  } catch {
    return { ok: false, reason: 'json' }
  }
}

export function numberInRange(
  field: 'temperature' | 'topP' | 'maxTokens' | 'timeout' | 'multiplier',
  value: number | undefined,
  outputLimit = 1_000_000_000,
) {
  if (value === undefined) return true
  if (!Number.isFinite(value)) return false
  switch (field) {
    case 'temperature':
      return value >= 0 && value <= 2
    case 'topP':
      return value >= 0 && value <= 1
    case 'maxTokens':
      return Number.isInteger(value) && value > 0 && value <= outputLimit
    case 'timeout':
      return value > 0 && value <= 86400
    case 'multiplier':
      return value >= 0
  }
}

// Keep empty entries while typing so that a trailing comma can start a new level.
// Remove them on save, and let the provider supply the list when the field is cleared.
export function normalizeEfforts(manual: Capabilities) {
  const result = { ...manual }
  const efforts = [...new Set(manual.reasoningEfforts?.map((s) => s.trim()).filter(Boolean))]
  if (efforts.length) result.reasoningEfforts = efforts
  else delete result.reasoningEfforts
  return result
}

// Keep the quick picker and the outgoing request in agreement, including when
// a chat changes model but retains an effort supported by the previous one.
export function thinking(model: Pick<Model, 'api' | 'manual' | 'disabled'>, requested?: string) {
  const caps = { ...model.api, ...model.manual }
  const disabled = model.disabled.includes('reasoning_effort')
  const unavailable = disabled || caps.reasoning === 'no'
  const levels = [...new Set(caps.reasoningEfforts?.map((s) => s.trim()).filter(Boolean))]
  const mismatch = !!requested && !!levels.length && !levels.includes(requested)
  return {
    disabled,
    unavailable,
    mismatch,
    unknown: !levels.length && caps.reasoning !== 'yes',
    options: levels.length
      ? levels
      : [
          ...new Set([
            'none',
            'minimal',
            'low',
            'medium',
            'high',
            'xhigh',
            'max',
            ...(requested ? [requested] : []),
          ]),
        ],
    effort: unavailable || mismatch ? undefined : requested,
  }
}
