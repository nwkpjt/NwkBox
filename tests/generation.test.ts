import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adapters, type StreamEvent } from '../src/core'
import { ProviderError } from '../src/core/errors'
import * as search from '../src/core/webSearch'
import { Store } from '../src/main/db'
import { Generation } from '../src/main/generation'
import { schemas } from '../src/shared/schemas'
import type { Message } from '../src/shared/types'

const chatId = randomUUID()
const otherId = randomUUID()
const prompt = { chatId, text: 'Hello', attachments: [] }
let root: string
let db: Store
let sql: DatabaseSync
let gen: Generation
let finals: Message[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nwkbox-generation-'))
  db = new Store(root)
  const modelId = randomUUID()
  db.saveModel({
    id: modelId,
    providerId: db.state().providers[0].id,
    apiId: 'test',
    name: 'Test',
    group: '',
    favorite: false,
    missing: false,
    api: {},
    manual: {},
    params: {},
    think: false,
    disabled: [],
  })
  for (const id of [chatId, otherId]) {
    db.saveChat({
      id,
      modelId,
      title: 'Chat',
      draft: '',
      params: {},
      pinned: false,
      archived: false,
      updatedAt: new Date().toISOString(),
    })
  }
  sql = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  sql.exec(`
    CREATE TRIGGER reject_final BEFORE UPDATE OF status ON messages
    WHEN NEW.status != 'streaming'
    BEGIN SELECT RAISE(ABORT, 'write failed'); END
  `)
  finals = []
  gen = new Generation(db, { get: () => ({ key: '', headers: {} }) }, ({ message }) => {
    if (message.status !== 'streaming') finals.push(message)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  sql.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

const adapter = adapters.get('openai-chat')!

it('keeps the final answer across write failures and retries only the local write', async () => {
  const stream = vi
    .spyOn(adapter, 'stream')
    .mockImplementation(async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'reasoning_delta', text: 'Thought' }
      yield { type: 'text_delta', text: 'Answer' }
      yield { type: 'usage', output: 5 }
    })
  const { messageId } = gen.start(prompt)
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  expect(finals[0]).toMatchObject({
    id: messageId,
    status: 'completed',
    text: 'Answer',
    reasoning: 'Thought',
    usage: { output: 5 },
  })
  expect(db.timeline(chatId).at(-1)).toMatchObject({ status: 'streaming', text: '' })
  const pending = { ...finals[0], unsaved: true }
  expect(schemas['messages.timeline'][1].parse(gen.timeline(chatId)).at(-1)).toEqual(pending)
  expect(() => gen.start(prompt)).toThrow('Unsaved response')
  expect(() => gen.savePending(chatId, randomUUID())).toThrow('Pending message')
  expect(() => gen.savePending(otherId, messageId)).toThrow('Pending message')
  expect(() => gen.savePending(chatId, messageId)).toThrow('write failed')
  expect(gen.timeline(chatId).at(-1)).toEqual(pending)

  sql.exec('DROP TRIGGER reject_final')
  gen.start({ ...prompt, chatId: otherId })
  await vi.waitFor(() => expect(finals).toHaveLength(2))
  expect(gen.timeline(otherId).at(-1)).toEqual(finals[1])
  gen.savePending(chatId, messageId)
  expect(gen.timeline(chatId).at(-1)).toEqual(finals[0])
  expect(db.search('Answer')).toHaveLength(2)
  expect(() => gen.savePending(chatId, messageId)).toThrow('Pending message')
  expect(stream).toHaveBeenCalledTimes(2)
})

it('preserves provider errors and discards pending responses by chat or profile', async () => {
  vi.spyOn(adapter, 'stream').mockImplementation(async function* (): AsyncGenerator<StreamEvent> {
    yield { type: 'text_delta', text: 'Partial' }
    throw new ProviderError('interrupted', 'EOF')
  })
  const first = gen.start(prompt)
  const other = gen.start({ ...prompt, chatId: otherId })
  await vi.waitFor(() => expect(finals).toHaveLength(2))
  expect(gen.timeline(chatId).at(-1)).toMatchObject({
    unsaved: true,
    text: 'Partial',
    status: 'interrupted',
    error: { kind: 'interrupted', detail: 'EOF' },
  })
  db.removeChat(chatId)
  gen.discardPending(chatId)
  expect(() => gen.savePending(chatId, first.messageId)).toThrow('Pending message')
  expect(gen.timeline(otherId).at(-1)?.unsaved).toBe(true)
  db.clearHistory()
  gen.discardPending()
  expect(() => gen.savePending(otherId, other.messageId)).toThrow('Pending message')
})

it('accepts only identifiers for local save retries', () => {
  const input = { chatId, messageId: randomUUID() }
  const [parse] = schemas['generation.savePending']
  expect(parse.parse(input)).toEqual(input)
  expect(parse.safeParse({ ...input, text: 'replacement' }).success).toBe(false)
})

it('commits all pending answers together on exit and permits another local retry on failure', async () => {
  const stream = vi
    .spyOn(adapter, 'stream')
    .mockImplementation(async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', text: 'Response' }
    })
  expect(gen.pendingCount).toBe(0)
  gen.start(prompt)
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  gen.start({ ...prompt, chatId: otherId })
  await vi.waitFor(() => expect(finals).toHaveLength(2))
  expect(gen.pendingCount).toBe(2)

  // A failure on the second answer must roll back the first one too.
  sql.exec(`
    DROP TRIGGER reject_final;
    CREATE TRIGGER reject_second BEFORE UPDATE OF status ON messages
    WHEN NEW.chat_id = '${otherId}'
    BEGIN SELECT RAISE(ABORT, 'second write failed'); END
  `)
  const drafts = new Map([[chatId, 'still editing']])
  expect(() => gen.saveAllPending(drafts)).toThrow('second write failed')
  expect(db.state().chats.find((chat) => chat.id === chatId)?.draft).toBe('')
  expect(gen.pendingCount).toBe(2)
  for (const id of [chatId, otherId]) {
    expect(db.timeline(id).at(-1)).toMatchObject({ status: 'streaming', text: '' })
    expect(gen.timeline(id).at(-1)).toMatchObject({ unsaved: true, text: 'Response' })
  }

  sql.exec('DROP TRIGGER reject_second')
  gen.saveAllPending(drafts)
  expect(db.state().chats.find((chat) => chat.id === chatId)?.draft).toBe('still editing')
  expect(gen.pendingCount).toBe(0)
  expect(db.timeline(chatId).at(-1)).toEqual(finals[0])
  expect(db.timeline(otherId).at(-1)).toEqual(finals[1])
  expect(stream).toHaveBeenCalledTimes(2)
})

it('updates only draft text and never recreates a removed chat on a late keystroke', () => {
  const chat = db.state().chats.find((item) => item.id === chatId)!
  const [schema] = schemas['chats.draft']
  const input = { id: chatId, text: 'new text' }
  expect(schema.parse(input)).toEqual(input)
  expect(schema.safeParse({ ...input, leaf: randomUUID() }).success).toBe(false)
  expect(schema.safeParse({ ...input, text: 'x'.repeat(1_000_001) }).success).toBe(false)
  db.saveDraft(chatId, input.text)
  expect(db.state().chats.find((item) => item.id === chatId)).toEqual({ ...chat, draft: input.text })
  db.saveDraft(chatId, '')
  expect(db.state().chats.find((item) => item.id === chatId)).toEqual(chat)
  db.removeChat(chatId)
  expect(() => db.saveDraft(chatId, 'stale')).toThrow('invalid_chat')
  expect(db.state().chats.some((item) => item.id === chatId)).toBe(false)
})

const searchEndpoint = 'http://127.0.0.1:4321'
const link = { title: 'Example', url: 'https://example.org/report' }
const result = { ...link, snippet: 'transient search evidence' }
const withSearch = { ...prompt, searchEndpoint }

function searchFixture() {
  db.saveSettings({ ...db.state().settings, searchEndpoint })
  const lookup = vi.spyOn(search, 'webSearch').mockResolvedValue([result])
  const stream = vi
    .spyOn(adapter, 'stream')
    .mockImplementation(async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', text: 'Response [1]' }
    })
  return { lookup, stream }
}

it('requires the user-selected search endpoint and never looks up a preview or ordinary send', async () => {
  const { lookup, stream } = searchFixture()
  expect(gen.prepare(withSearch, true).search).toBeUndefined()
  for (const endpoint of ['http://127.0.0.1:4322', 'http://unsafe.example', searchEndpoint + '?secret=x']) {
    const input = { ...prompt, searchEndpoint: endpoint }
    expect(() => gen.start(input)).toThrow(expect.objectContaining({ kind: 'search_config' }))
  }
  expect(schemas['generation.start'][0].safeParse({ ...prompt, searchEndpoint: 'file:///a' }).success).toBe(false)
  expect(db.timeline(chatId)).toEqual([])
  gen.start(prompt)
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  expect(stream).toHaveBeenCalledTimes(1)
  expect(lookup).not.toHaveBeenCalled()
})

it('uses the search snippet once, keeping links only on the selected answer through a local retry', async () => {
  const { lookup, stream } = searchFixture()
  const { messageId } = gen.start({
    ...withSearch,
    attachments: [{ id: randomUUID(), name: 'doc.txt', size: 3, mime: 'text/plain', text: 'abc' }],
  })
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  expect(lookup).toHaveBeenCalledWith(searchEndpoint, prompt.text, expect.any(AbortSignal))
  expect(JSON.stringify(stream.mock.calls[0][2])).toContain(result.snippet)
  expect(gen.timeline(chatId).at(-1)).toMatchObject({ unsaved: true, sources: [link] })
  sql.exec('DROP TRIGGER reject_final')
  gen.savePending(chatId, messageId)
  expect(db.messages(chatId)[0].text).toBe(prompt.text)
  expect(db.messages(chatId)[1].sources).toEqual([link])
  expect(JSON.stringify(db.messages(chatId))).not.toContain(result.snippet)
  expect(JSON.stringify(gen.prepare(prompt, true).request.body)).not.toContain(result.snippet)
  gen.start({ ...prompt, retryId: messageId, text: '' })
  await vi.waitFor(() => expect(finals).toHaveLength(2))
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(stream).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(stream.mock.calls[1][2])).not.toContain(link.url)
  expect(db.timeline(chatId).at(-1)?.sources).toBeUndefined()
})

it('rechecks the context budget with search results before calling the model', async () => {
  const { lookup, stream } = searchFixture()
  sql.exec('DROP TRIGGER reject_final')
  const model = db.state().models[0]
  db.saveModel({ ...model, manual: { contextWindow: gen.prepare(prompt, true).request.estimate + 1 } })
  gen.start(withSearch)
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(stream).not.toHaveBeenCalled()
  expect(db.timeline(chatId).at(-1)).toMatchObject({ status: 'failed', error: { kind: 'context_length' } })
})

it('cancels an in-flight search without submitting a late result to the model', async () => {
  const { lookup, stream } = searchFixture()
  sql.exec('DROP TRIGGER reject_final')
  const { requestId } = gen.start(withSearch)
  gen.cancel(requestId)
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  expect(lookup.mock.calls[0][2].aborted).toBe(true)
  expect(stream).not.toHaveBeenCalled()
  expect(db.timeline(chatId).at(-1)?.status).toBe('cancelled')
  expect(() => gen.assertIdle()).not.toThrow()
})

it('does not fall back to a model request when the search service finds no results', async () => {
  const { lookup, stream } = searchFixture()
  lookup.mockRejectedValueOnce(new ProviderError('search_empty', 'No sources'))
  sql.exec('DROP TRIGGER reject_final')
  gen.start(withSearch)
  await vi.waitFor(() => expect(finals).toHaveLength(1))
  expect(stream).not.toHaveBeenCalled()
  expect(db.timeline(chatId).at(-1)).toMatchObject({
    sources: [],
    status: 'failed',
    error: { kind: 'search_empty' },
  })
})
