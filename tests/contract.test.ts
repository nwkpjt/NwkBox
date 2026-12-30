import { expect, test } from 'vitest'
import { branch } from '../src/main/db/read'
import { resolveParams } from '../src/main/generation'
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

test('image metadata is accepted only for estimates, preview and timeline', () => {
  const image = { id: crypto.randomUUID(), name: 'preview.png', size: 1, mime: 'image/png' }
  const input = { chatId: crypto.randomUUID(), text: '', attachments: [image] }
  expect(schemas['generation.preview'][0].safeParse(input).success).toBe(true)
  expect(schemas['generation.estimate'][0].safeParse(input).success).toBe(true)
  expect(schemas['generation.start'][0].safeParse(input).success).toBe(false)
  const message = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: 'completed',
    excluded: false,
    role: 'user',
    reasoning: '',
  }
  expect(schemas['messages.timeline'][1].safeParse([message]).success).toBe(true)
  expect(
    schemas['messages.timeline'][1].safeParse([
      { ...message, attachments: [{ ...image, dataUrl: 'data:image/png;base64,AA==' }] },
    ]).success,
  ).toBe(false)
  expect(
    schemas['generation.estimate'][1].safeParse({
      estimate: 1,
      output: 0,
      system: 0,
      images: 0,
      documents: 0,
      body: {},
    }).success,
  ).toBe(false)
})

test('only preview accepts draft parameters and applies the same validation as persisted settings', () => {
  const args = { chatId: crypto.randomUUID(), text: 'draft', attachments: [], chatParams: { temperature: 0 } }
  expect(schemas['generation.preview'][0].safeParse(args).success).toBe(true)
  expect(schemas['generation.start'][0].safeParse(args).success).toBe(false)
  expect(schemas['generation.estimate'][0].safeParse(args).success).toBe(false)
  for (const chatParams of [{ temperature: 5 }, { extra: { api_key: 'synthetic' } }, { maxTokens: 1.5 }]) {
    expect(schemas['generation.preview'][0].safeParse({ ...args, chatParams }).success).toBe(false)
  }
})
