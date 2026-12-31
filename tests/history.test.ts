import { Generation } from '../src/main/generation'
import type { Secrets } from '../src/main/secrets'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Store } from '../src/main/db'
import type { Message } from '../src/shared/types'

let root: string
let store: Store
const chatId = randomUUID()
const otherChat = randomUUID()
const now = new Date().toISOString()
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII='
const image = { id: randomUUID(), name: 'p.png', mime: 'image/png', size: Buffer.from(png, 'base64').length }
const document = { id: randomUUID(), name: 'note.txt', mime: 'text/plain', size: 7 }
const picture = { ...image, dataUrl: 'data:image/png;base64,' + png }
const note = { ...document, text: 'context' }
const first: Message = {
  id: randomUUID(),
  chatId,
  role: 'user',
  createdAt: now,
  text: 'first',
  reasoning: '',
  status: 'completed',
  excluded: false,
  attachments: [picture, note],
}
const reply: Message = {
  ...first,
  id: randomUUID(),
  parentId: first.id,
  role: 'assistant',
  text: 'answer',
  reasoning: 'reasoning',
  attachments: [],
  usage: { output: 20 },
}
const next = { ...first, id: randomUUID(), parentId: reply.id, text: 'next', attachments: [note] }
const alternative = { ...next, id: randomUUID(), text: 'other', attachments: [picture] }

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nwkbox-history-'))
  store = new Store(root)
  for (const id of [chatId, otherChat]) {
    store.saveChat({
      id,
      title: 'Chat',
      draft: '',
      updatedAt: now,
      pinned: false,
      archived: false,
      params: {},
    })
  }
  for (const message of [first, reply, next, alternative]) store.putMessage(message)
})

afterEach(() => {
  store.close()
  rmSync(root, { recursive: true, force: true })
})

it('returns only attachment metadata across the timeline while keeping full exports intact', () => {
  expect(store.timeline(chatId)).toEqual([
    { ...first, attachments: [image, document] },
    reply,
    { ...next, attachments: [document] },
    { ...alternative, attachments: [image] },
  ])
  expect(store.timeline(otherChat)).toEqual([])
  expect(store.messages(chatId)).toEqual([first, reply, next, alternative])
})

it('scopes file reads by chat, message and optional attachment ID', () => {
  expect(store.messageFiles(chatId, first.id)).toEqual([picture, note])
  expect(store.messageFiles(chatId, first.id, image.id)).toEqual([picture])
  expect(store.messageFiles(chatId, next.id, image.id)).toEqual([])
  expect(store.messageFiles(chatId, reply.id)).toEqual([])
  expect(() => store.messageFiles(otherChat, first.id)).toThrow('invalid_message')
  expect(() => store.messageFiles(chatId, randomUUID())).toThrow('invalid_message')
})

it('reads only the selected branch and keeps document bodies but no image bytes in previews', () => {
  expect(store.contextMessages(chatId, undefined, true)).toEqual([])
  expect(store.contextMessages(chatId, next.id, false)).toEqual([first, reply, next])
  expect(store.contextMessages(chatId, alternative.id, true)).toEqual([
    { ...first, attachments: [image, note] },
    reply,
    { ...alternative, attachments: [image] },
  ])
  expect(() => store.contextMessages(otherChat, first.id, false)).toThrow('invalid_tree')
})

it('excludes files from the request but keeps them in the transcript and on disk', () => {
  expect(store.setExcluded(otherChat, first.id, true)).toBe(false)
  expect(store.setExcluded(chatId, first.id, true)).toBe(true)
  for (const preview of [true, false]) {
    expect(store.contextMessages(chatId, next.id, preview)).toEqual([
      { ...first, excluded: true, attachments: [] },
      reply,
      next,
    ])
  }
  expect(store.messageFiles(chatId, first.id)).toEqual([picture, note])
  expect(store.search('first')).toMatchObject([{ messageId: first.id }])
  expect(store.setExcluded(chatId, first.id, false)).toBe(true)
  expect(store.contextMessages(chatId, first.id, false)).toEqual([first])
  store.putMessage({ ...reply, status: 'streaming' })
  expect(store.setExcluded(chatId, reply.id, true)).toBe(false)
})

it('terminates on cycles even when foreign keys are valid', () => {
  const id = randomUUID()
  store.putMessage({ ...first, id, parentId: id })
  expect(() => store.contextMessages(chatId, id, true)).toThrow('invalid_tree')
})

it('reads deep branches in parent order without a per-message recursion limit', () => {
  const ids = [first.id, reply.id]
  store.transaction(() => {
    for (let i = 0; i < 1200; i++) {
      const id = randomUUID()
      store.putMessage({ ...next, id, parentId: ids.at(-1), attachments: [] })
      ids.push(id)
    }
  })
  expect(store.contextMessages(chatId, ids.at(-1), true).map((m) => m.id)).toEqual(ids)
})

function generation() {
  const state = store.state()
  const modelId = randomUUID()
  store.saveModel({
    id: modelId,
    providerId: state.providers[0].id,
    name: 'Vision',
    apiId: 'local',
    group: '',
    favorite: false,
    missing: false,
    api: { visionInput: 'yes' },
    manual: {},
    params: {},
    disabled: [],
    think: false,
  })
  store.saveChat({ ...state.chats.find((c) => c.id === chatId)!, modelId, leaf: next.id })
  return new Generation(store, {} as Secrets, () => {})
}

it('keeps preview counts identical to the active request and submits only real images', () => {
  const gen = generation()
  const input = { chatId, text: 'question', attachments: [picture] }
  const preview = gen.prepare({ ...input, attachments: [image] }, true).request
  const wire = gen.prepare(input).request
  expect(preview.estimate).toBe(wire.estimate)
  expect(preview.images).toBe(2)
  expect(JSON.stringify(preview.body)).not.toContain(png)
  expect(JSON.stringify(preview.body)).toContain('[image]')
  expect(JSON.stringify(wire.body)).toContain(png)
  expect(JSON.stringify(wire.body)).not.toContain('other')
  expect(() => gen.prepare({ ...input, attachments: [image] })).toThrow()
})
it('editing replaces the prompt and retrying restores an excluded prompt with its files', () => {
  const gen = generation()
  const input = { chatId, text: 'edited', attachments: [] }
  expect(gen.prepare({ ...input, editId: first.id }).request.body).toMatchObject({
    messages: [{ role: 'user', content: 'edited' }],
  })
  store.setExcluded(chatId, first.id, true)
  expect(gen.prepare(input).request.images).toBe(0)
  const retry = gen.prepare({ ...input, text: '', retryId: reply.id })
  expect(retry.request.images).toBe(1)
  expect(retry.user.attachments).toEqual([picture, note])
  expect(() => gen.prepare({ ...input, editId: reply.id })).toThrow()
  expect(() => gen.prepare({ ...input, retryId: next.id })).toThrow()
})
it('rejects cleared extraction even with a nonempty history before writing or contacting a provider', () => {
  const gen = generation()
  const before = store.timeline(chatId)
  expect(() => gen.start({ chatId, text: '', attachments: [{ ...note, text: '   ' }] })).toThrow(
    expect.objectContaining({ kind: 'attachment_empty' }),
  )
  expect(store.timeline(chatId)).toEqual(before)
})

it('checks a known context limit before reading image data, then sends full images when the request fits', () => {
  const gen = generation()
  const model = store.state().models[0]
  const input = { chatId, text: 'next question', attachments: [] }
  store.saveModel({ ...model, manual: { contextWindow: 1024 } })
  const files = vi.spyOn(store, 'messageFiles')
  const reads = vi.spyOn(store, 'contextMessages')
  expect(() => gen.start(input)).toThrow(expect.objectContaining({ kind: 'context_length' }))
  expect(reads).toHaveBeenCalledWith(chatId, next.id, true)
  expect(files).not.toHaveBeenCalled()
  store.saveModel({ ...model, manual: { contextWindow: 16384 } })
  const request = gen.prepare(input).request
  expect(JSON.stringify(request.body)).toContain(png)
  expect(files).toHaveBeenCalledExactlyOnceWith(chatId, first.id)
  expect(gen.prepare({ ...input, retryId: reply.id }).user.attachments).toEqual([picture, note])
  expect(() => gen.prepare({ ...input, attachments: [image] })).toThrow()
})

it('previews draft parameters without modifying settings or writing a message', () => {
  const gen = generation()
  const input = { chatId, text: 'question', attachments: [] }
  const draft = { temperature: 0, effort: 'high', maxTokens: 200 }
  const preview = gen.prepare(input, true, draft).request
  expect(preview.output).toBe(200)
  expect(preview.body).toMatchObject({ temperature: 0, reasoning_effort: 'high' })
  expect(gen.prepare(input).request.output).toBe(0)
  expect(store.timeline(chatId)).toHaveLength(4)
})
