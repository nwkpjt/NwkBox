import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/main/db'
import { migrations } from '../src/main/db/migrations'
import type { Chat, Message } from '../src/shared/types'

let root: string
let store: Store
let chat: Chat
let question: Message
let reply: Message

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nwkbox-data-'))
  store = new Store(root)
  chat = {
    id: randomUUID(),
    title: 'Первый диалог',
    draft: 'private draft',
    params: { system: 'private system' },
    pinned: false,
    archived: false,
    updatedAt: new Date().toISOString(),
  }
  question = {
    id: randomUUID(),
    chatId: chat.id,
    role: 'user',
    createdAt: chat.updatedAt,
    text: 'Проверка поиска',
    reasoning: '',
    excluded: false,
    status: 'completed',
    attachments: [{ id: randomUUID(), name: 'notes.md', size: 3, mime: 'text/markdown', text: 'abc' }],
  }
  reply = {
    ...question,
    id: randomUUID(),
    role: 'assistant',
    parentId: question.id,
    provider: 'private provider',
    text: 'Hello, world',
    usage: { input: 15, output: 10 },
    reasoning: 'r',
    attachments: [],
  }
  chat.leaf = reply.id
  store.transaction(() => {
    store.saveChat(chat)
    store.putMessage(question)
    store.putMessage(reply)
  })
})

afterEach(() => {
  store.close()
  rmSync(root, { recursive: true, force: true })
})

it('persists settings, independent branches, attachment content and interrupted responses', () => {
  const branch = { ...reply, id: randomUUID(), text: 'partial', status: 'streaming' as const }
  store.saveSettings({ ...store.state().settings, theme: 'dark' })
  store.putMessage(branch)
  store.saveChat({ ...chat, leaf: branch.id })
  store.close()
  store = new Store(root)
  expect(store.messages(chat.id)).toEqual([question, reply, { ...branch, status: 'interrupted' }])
  expect(store.state().settings.theme).toBe('dark')
  expect(store.state().chats[0].leaf).toBe(branch.id)
  if (process.platform !== 'win32') {
    expect(statSync(root).mode & 0o777).toBe(0o700)
    expect(statSync(join(root, 'nwkbox.sqlite')).mode & 0o777).toBe(0o600)
  }
})

it('indexes Russian prefixes and removes stale FTS rows for edits and deletes', () => {
  expect(store.search('перв')).toMatchObject([{ chatId: chat.id }])
  expect(store.search('пров ПОИ')).toMatchObject([{ messageId: question.id }])
  expect(store.search('""***')).toEqual([])
  store.putMessage({ ...reply, text: 'replacement' })
  expect(store.search('world')).toEqual([])
  expect(store.search('replacement')).toHaveLength(1)
  store.removeChat(chat.id)
  expect(store.messages(chat.id)).toEqual([])
  expect(store.search('replacement')).toEqual([])
  expect(store.search('диалог')).toEqual([])
})

it('keeps a single searchable title across draft edits and renames', () => {
  for (const draft of ['x', 'xy', 'xyz']) store.saveChat({ ...chat, draft })
  expect(store.state().chats[0].draft).toBe('xyz')
  expect(store.search('диалог')).toHaveLength(1)
  expect(store.search('xyz')).toEqual([])
  store.saveChat({ ...chat, title: 'Новая тема' })
  expect(store.search('диалог')).toEqual([])
  expect(store.search('новая')).toMatchObject([{ chatId: chat.id }])
})

it('rejects invalid parent/leaf ownership and rolls back multi-step updates', () => {
  const id = randomUUID()
  expect(() => store.saveChat({ ...chat, id })).toThrow()
  store.saveChat({ ...chat, id, leaf: undefined })
  expect(() => store.putMessage({ ...reply, id: randomUUID(), chatId: id })).toThrow()
  expect(() => store.putMessage({ ...reply, parentId: reply.id })).toThrow()
  expect(() =>
    store.transaction(() => {
      store.removeChat(chat.id)
      store.saveFolder({ id: randomUUID(), name: 'new' })
      throw new Error('rollback')
    }),
  ).toThrow('rollback')
  expect(store.state().folders).toHaveLength(0)
  expect(store.search('world')).toHaveLength(1)
})

it('rebuilds FTS when opening a v1 fixture and refuses newer versions', () => {
  const file = join(root, 'nwkbox.sqlite')
  store.close()
  rmSync(file)
  const db = new DatabaseSync(file)
  db.exec(migrations[0])
  db.exec('PRAGMA user_version=1')
  db.prepare(
    `INSERT INTO chats(id,title,updated_at,pinned,archived,draft,params) VALUES(?,?,?,0,0,'','{}')`,
  ).run(chat.id, chat.title, chat.updatedAt)
  db.close()
  store = new Store(root)
  expect(store.search('диалог')).toHaveLength(1)
  const invalid = join(root, 'newer')
  const future = new Store(invalid)
  future.close()
  const newer = new DatabaseSync(join(invalid, 'nwkbox.sqlite'))
  newer.exec('PRAGMA user_version=999')
  newer.close()
  expect(() => new Store(invalid)).toThrow('unsupported_schema')
})

it('rotates secret references on origin changes and restores validated snapshots with fresh bindings', () => {
  const file = join(root, 'profile.sqlite')
  const provider = store.state().providers[0]
  const original = store.secretId(provider.id)
  store.saveProvider({ ...provider, name: 'test' })
  expect(store.secretId(provider.id)).toBe(original)
  expect(() =>
    store.transaction(() => {
      store.saveProvider(provider, true)
      expect(store.secretId(provider.id)).not.toBe(original)
      throw new Error('failed credential write')
    }),
  ).toThrow('failed credential write')
  expect(store.secretId(provider.id)).toBe(original)
  store.backup(file)
  store.saveProvider({ ...provider, baseUrl: 'https://another.example/v1' })
  expect(store.secretId(provider.id)).not.toBe(original)
  store.reset()
  expect(store.state().chats).toEqual([])
  store.restore(file)
  expect(store.messages(chat.id)).toEqual([question, reply])
  expect(store.search('проверка')).toHaveLength(1)
  expect(store.secretId(provider.id)).not.toBe(original)
  const malformed = new DatabaseSync(file)
  malformed.exec('CREATE TABLE extra(data TEXT)')
  malformed.close()
  expect(() => store.restore(file)).toThrow('invalid_snapshot')
  expect(store.messages(chat.id)).toHaveLength(2)
  expect(() => store.backup(join(root, 'nwkbox.sqlite'))).toThrow('unsafe_destination')
})

it('exports only the selected branch in Markdown and imports a frozen JSON preview with fresh IDs', () => {
  store.putMessage({ ...reply, id: randomUUID(), text: 'alternate' })
  const file = join(root, 'chat.json')
  store.exportMarkdown(file, chat.id)
  const markdown = readFileSync(file, 'utf8')
  expect(markdown).toContain('Hello, world')
  expect(markdown).not.toContain('alternate')
  store.exportJSON(file, [chat.id])
  expect(readFileSync(file, 'utf8')).not.toContain('private')
  expect(store.previewImport(file)).toEqual([{ id: chat.id, title: chat.title, count: 3 }])
  writeFileSync(file, '{}')
  expect(() => store.importChats([randomUUID()])).toThrow()
  const [id] = store.importChats([chat.id])
  expect(id).not.toBe(chat.id)
  const messages = store.messages(id)
  expect(messages[0].id).not.toBe(question.id)
  expect(messages[1].parentId).toBe(messages[0].id)
  expect(messages[2].parentId).toBe(messages[0].id)
  expect(messages[0].attachments[0].text).toBe('abc')
  expect(() => store.importChats([chat.id])).toThrow()
})

it('rejects oversized data, traversal, malformed archives and cross-chat links without writes', () => {
  const file = join(root, 'chat.json')
  store.exportJSON(file, [chat.id])
  const archive = JSON.parse(readFileSync(file, 'utf8'))
  for (const name of ['../file', '..\\secrets', 'dir/a']) {
    archive.chats[0].messages[0].attachments[0].name = name
    writeFileSync(file, JSON.stringify(archive))
    expect(() => store.previewImport(file)).toThrow('invalid_archive')
  }
  archive.chats[0].messages[0].attachments = []
  archive.chats[0].messages[0].parentId = reply.id
  writeFileSync(file, JSON.stringify(archive))
  expect(() => store.previewImport(file)).toThrow('invalid_archive')
  truncateSync(file, 64 * 1024 ** 2 + 1)
  expect(() => store.previewImport(file)).toThrow('invalid_archive')
  expect(store.state().chats).toHaveLength(1)
})

it('preserves binary image parts through JSON and SQLite while rejecting fake image bytes', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII='
  const file = {
    id: randomUUID(),
    name: 'pixel.png',
    size: Buffer.from(png, 'base64').length,
    mime: 'image/png',
    dataUrl: 'data:image/png;base64,' + png,
  }
  store.putMessage({ ...question, attachments: [file] })
  const json = join(root, 'image.json')
  const backup = join(root, 'backup.sqlite')
  store.exportJSON(json, [chat.id])
  store.previewImport(json)
  const [imported] = store.importChats([chat.id])
  store.backup(backup)
  store.clearHistory()
  store.restore(backup)
  expect(store.messages(imported)[0].attachments[0].dataUrl).toBe(file.dataUrl)
  writeFileSync(json, readFileSync(json, 'utf8').replace(png, 'x' + png.slice(1)))
  expect(() => store.previewImport(json)).toThrow('invalid_archive')
})

it('keeps history after model and folder removal and enforces per-provider unique model IDs', () => {
  const providerId = store.state().providers[0].id
  const id = randomUUID()
  const folderId = randomUUID()
  const model = {
    id,
    providerId,
    name: 'local',
    apiId: 'local',
    group: '',
    favorite: false,
    missing: false,
    manual: {},
    api: {},
    params: {},
    think: false,
    disabled: [],
  }
  store.saveModel(model)
  expect(() => store.saveModel({ ...model, id: randomUUID() })).toThrow()
  store.saveFolder({ id: folderId, name: 'personal' })
  store.saveChat({ ...chat, folderId, modelId: id })
  store.removeProvider(providerId)
  store.removeFolder(folderId)
  expect(store.state().chats[0]).toMatchObject({ modelId: undefined, folderId: undefined })
  expect(store.state().models).toEqual([])
  expect(store.messages(chat.id)).toHaveLength(2)
})

it.each([
  ['missing text in an inactive branch', 'DELETE FROM message_parts WHERE message_id = ?'],
  ['missing generation metadata', 'DELETE FROM generation_runs WHERE message_id = ?'],
  ['inconsistent provider identity', "UPDATE providers SET config=json_set(config, '$.id', ?)"],
])('rejects a snapshot with %s before replacing the current profile', (_, sql) => {
  const alternate = { ...reply, id: randomUUID(), text: 'other branch' }
  store.putMessage(alternate)
  const file = join(root, 'damaged.sqlite')
  store.backup(file)
  const snapshot = new DatabaseSync(file)
  try {
    snapshot.prepare(sql).run(alternate.id)
  } finally {
    snapshot.close()
  }
  const provider = store.state().providers[0]
  const previous = store.secretId(provider.id)
  store.saveChat({ ...chat, draft: 'new draft' })
  expect(() => store.restore(file)).toThrow('invalid_snapshot')
  expect(store.secretId(provider.id)).toBe(previous)
  expect(store.state().chats[0].draft).toBe('new draft')
  expect(store.messages(chat.id)).toEqual([question, reply, alternate])
})

it('preserves the last valid backup when a source message is incomplete', () => {
  const file = join(root, 'last-good.sqlite')
  store.backup(file)
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  const original = readFileSync(file)
  const profile = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  try {
    profile.prepare('DELETE FROM message_parts WHERE message_id=?').run(reply.id)
  } finally {
    profile.close()
  }
  expect(() => store.backup(file)).toThrow('invalid_snapshot')
  expect(readFileSync(file).equals(original)).toBe(true)
  store.restore(file)
  expect(store.messages(chat.id)).toEqual([question, reply])
})

it('keeps web links with the right branch across restarts, exports and snapshot restore', () => {
  const sources = [{ title: 'Результат', url: 'https://example.org/page' }]
  const alternate = { ...reply, id: randomUUID(), text: 'Other answer', sources }
  store.putMessage({ ...alternate, sources: [], status: 'streaming' })
  store.putMessage(alternate)
  store.saveSettings({ ...store.state().settings, searchEndpoint: 'https://search.example.org' })
  store.close()
  store = new Store(root)
  expect(store.timeline(chat.id).map((m) => m.sources)).toEqual([undefined, undefined, sources])
  const markdown = join(root, 'answers.md')
  store.exportMarkdown(markdown, chat.id)
  expect(readFileSync(markdown, 'utf8')).not.toContain(sources[0].url)
  store.saveChat({ ...chat, leaf: alternate.id })
  store.exportMarkdown(markdown, chat.id)
  expect(readFileSync(markdown, 'utf8')).toContain(sources[0].url)
  const archive = join(root, 'answers.json')
  store.exportJSON(archive, [chat.id])
  const saved = readFileSync(archive, 'utf8')
  expect(saved).not.toContain('search.example.org')
  store.previewImport(archive)
  const [id] = store.importChats([chat.id])
  expect(store.messages(id).map((m) => m.sources)).toEqual([undefined, undefined, sources])
  writeFileSync(archive, saved.replace(sources[0].url, 'file:///local'))
  expect(() => store.previewImport(archive)).toThrow('invalid_archive')
  const file = join(root, 'sources.sqlite')
  store.backup(file)
  store.reset()
  store.restore(file)
  expect(store.messages(chat.id)).toEqual([question, reply, alternate])
  expect(store.state().settings.searchEndpoint).toBe('https://search.example.org')
  const malformed = new DatabaseSync(file)
  malformed.prepare('UPDATE web_sources SET links=?').run(JSON.stringify([{ title: 'bad', url: 'file:///a' }]))
  malformed.close()
  expect(() => store.restore(file)).toThrow('invalid_snapshot')
  expect(store.messages(chat.id)).toEqual([question, reply, alternate])
})

it('restores a pre-search v2 backup without modifying the supplied database', () => {
  const file = join(root, 'legacy.sqlite')
  store.backup(file)
  const legacy = new DatabaseSync(file)
  legacy.exec('DROP TABLE web_sources; PRAGMA user_version=2')
  legacy.close()
  const original = readFileSync(file)
  store.reset()
  store.restore(file)
  expect(readFileSync(file)).toEqual(original)
  expect(store.messages(chat.id)).toEqual([question, reply])
  expect(store.state().settings.searchEndpoint).toBeUndefined()
  const sources = [{ title: 'New source', url: 'https://example.org/' }]
  store.putMessage({ ...reply, sources })
  expect(store.timeline(chat.id).at(-1)?.sources).toEqual(sources)
})
