import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adapters, type StreamEvent } from '../src/core'
import { ProviderError } from '../src/core/errors'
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
  expect(() => gen.saveAllPending()).toThrow('second write failed')
  expect(gen.pendingCount).toBe(2)
  for (const id of [chatId, otherId]) {
    expect(db.timeline(id).at(-1)).toMatchObject({ status: 'streaming', text: '' })
    expect(gen.timeline(id).at(-1)).toMatchObject({ unsaved: true, text: 'Response' })
  }

  sql.exec('DROP TRIGGER reject_second')
  gen.saveAllPending()
  expect(gen.pendingCount).toBe(0)
  expect(db.timeline(chatId).at(-1)).toEqual(finals[0])
  expect(db.timeline(otherId).at(-1)).toEqual(finals[1])
  expect(stream).toHaveBeenCalledTimes(2)
})
