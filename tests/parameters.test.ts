import { expect, test } from 'vitest'
import { thinking, normalizeEfforts, numberInRange, parseExtra } from '../src/shared/parameters'
import { modelSchema } from '../src/shared/schemas'

const params = modelSchema.shape.params

test('the JSON editor preserves provider fields and allows clearing the override', () => {
  const value = { seed: 0, options: { enabled: false, stop: ['a', 'b'], empty: null } }
  expect(parseExtra(JSON.stringify(value))).toEqual({ ok: true, value })
  expect(parseExtra(' \n ')).toEqual({ ok: true, value: undefined })
  expect(parseExtra('{}')).toEqual({ ok: true, value: {} })
})

test('the JSON editor rejects malformed JSON, non-objects and unsafe nested keys', () => {
  for (const text of ['{', '[]', 'false', 'null', '"string"']) {
    expect(parseExtra(text)).toEqual({ ok: false, reason: 'json' })
  }
  for (const text of [
    '{"seed":1e999}',
    '{"sources":[{"api_key":"test"}]}',
    '{"nested":{"headers":{}}}',
    '{"__proto__":{}}',
  ]) {
    expect(parseExtra(text)).toEqual({ ok: false, reason: 'unsupported' })
  }
})

test('reserved wire fields cannot be silently overridden, nested provider options are allowed', () => {
  for (const key of ['model', 'stream', 'messages', 'reasoning_effort', 'top_p', 'max_completion_tokens']) {
    expect(parseExtra(JSON.stringify({ [key]: 1 }))).toEqual({ ok: false, reason: 'reserved' })
  }
  expect(parseExtra('{"settings":{"model":"x"}}').ok).toBe(true)
})

test('size and nesting limits match the IPC contract after JSON formatting', () => {
  for (const size of [65536, 65537]) {
    const extra = { x: 'a'.repeat(size - 8) }
    const parsed = parseExtra(JSON.stringify(extra, null, 2))
    expect(parsed.ok).toBe(size === 65536)
    expect(parsed.ok).toBe(params.safeParse({ extra }).success)
    if (!parsed.ok) expect(parsed.reason).toBe('size')
  }
  for (const depth of [20, 21]) {
    const text = '{"x":'.repeat(depth) + '1' + '}'.repeat(depth)
    expect(parseExtra(text).ok).toBe(depth === 20)
    expect(parseExtra(text).ok).toBe(params.safeParse({ extra: JSON.parse(text) }).success)
  }
})

test('number validation matches the IPC contract for optional fields and boundary values', () => {
  for (const field of ['temperature', 'topP', 'maxTokens', 'timeout'] as const) {
    for (const value of [undefined, NaN, Infinity, -1, 0, 0.05, 1, 1.1, 2, 3, 86400, 86401, 1e9, 1e9 + 1]) {
      expect(numberInRange(field, value)).toBe(params.safeParse({ [field]: value }).success)
    }
  }
  expect(numberInRange('maxTokens', 1024, 1024)).toBe(true)
  expect(numberInRange('maxTokens', 1025, 1024)).toBe(false)
  expect(numberInRange('multiplier', 0)).toBe(true)
  expect(numberInRange('multiplier', -1)).toBe(false)
})

test('manual reasoning levels survive typing a trailing comma and clearing restores API defaults', () => {
  const manual = { reasoningEfforts: ['low', ' high', 'low', ''], contextWindow: 8192 }
  const normalized = normalizeEfforts(manual)
  expect(normalized).toEqual({ reasoningEfforts: ['low', 'high'], contextWindow: 8192 })
  expect(modelSchema.shape.manual.safeParse(normalized).success).toBe(true)
  expect(manual.reasoningEfforts).toHaveLength(4)
  const cleared = normalizeEfforts({ reasoningEfforts: [' ', ''] })
  expect({ reasoningEfforts: ['medium'], ...cleared }).toEqual({ reasoningEfforts: ['medium'] })
})

test('an inherited custom level remains selectable when the next provider omits its list', () => {
  const model = { manual: {}, api: {}, disabled: [] }
  expect(thinking(model, 'research').options).toContain('research')
  expect(thinking(model, 'low').options.filter((x) => x === 'low')).toHaveLength(1)
  expect(thinking({ ...model, api: { reasoningEfforts: ['low'] } }, 'research')).toMatchObject({
    options: ['low'],
    mismatch: true,
    effort: undefined,
  })
})
