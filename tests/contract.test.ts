import { expect, test } from 'vitest'
import { branch, resolveParams } from '../src/main/generation'
import { schemas } from '../src/shared/schemas'
import type { Message } from '../src/shared/types'

test('IPC disallows extra capabilities and secret parameters', () => {
  expect(schemas['app.open'][0].safeParse('javascript:alert(1)').success).toBe(false)
  expect(
    schemas['generation.start'][0].safeParse({
      chatId: crypto.randomUUID(),
      text: '',
      attachments: [],
      path: '/file',
    }).success,
  ).toBe(false)
  const preset = { id: crypto.randomUUID(), name: 'Writer', template: '', description: '' }
  expect(
    schemas['presets.save'][0].safeParse({ ...preset, params: { extra: { nested: { API_KEY: 'x' } } } })
      .success,
  ).toBe(false)
  expect(
    schemas['presets.save'][0].safeParse({
      ...preset,
      params: { extra: { response_format: { type: 'json_object' } } },
    }).success,
  ).toBe(true)
})
test('inheritance preserves zero and distinguishes explicit none', () => {
  expect(
    resolveParams(
      { temperature: 1, system: 'model' },
      { effort: 'high', temperature: 0 },
      { effort: 'none', system: undefined },
    ),
  ).toEqual({ temperature: 0, system: 'model', effort: 'none' })
})
test('only current ancestors are selected and cyclic data rejected', () => {
  const history = [
    { id: 'one' },
    { id: 'two', parentId: 'one' },
    { id: 'three', parentId: 'one' },
  ] as Message[]
  expect(branch(history, 'three').map((m) => m.id)).toEqual(['one', 'three'])
  history[0].parentId = 'three'
  expect(() => branch(history, 'three')).toThrow()
  expect(() => branch(history, 'foreign')).toThrow()
})
