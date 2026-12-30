import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { validateImage } from '../../core/images'
import { validateProvider } from '../../core/network'
import {
  chatSchema,
  folderSchema,
  messageSchema,
  modelSchema,
  presetSchema,
  providerSchema,
  settingsSchema,
} from '../../shared/schemas'
import type { Chat, Message } from '../../shared/types'
import { migrations } from './migrations'
import { readMessages, readState } from './read'

export interface Transcript {
  chat: Chat
  messages: Message[]
}

const archiveBytes = 64 * 1024 ** 2
const snapshotBytes = 256 * 1024 ** 2
const chatLimit = 10000
const messageLimit = 100000
const recordLimits = {
  chats: chatLimit,
  messages: messageLimit,
  folders: chatLimit,
  presets: 10000,
  providers: 10000,
  models: 100000,
}
const publicChat = chatSchema.pick({
  id: true,
  title: true,
  updatedAt: true,
  pinned: true,
  archived: true,
  leaf: true,
})
const publicMessage = messageSchema.omit({ error: true, provider: true })
const archiveSchema = z.strictObject({
  format: z.literal('NwkBox'),
  version: z.literal(1),
  chats: z
    .array(
      z.strictObject({
        chat: publicChat,
        messages: z.array(publicMessage).max(messageLimit),
      }),
    )
    .min(1)
    .max(chatLimit),
})
const snapshotSchema = z.strictObject({
  settings: settingsSchema,
  providers: z.array(providerSchema).max(recordLimits.providers),
  models: z.array(modelSchema).max(recordLimits.models),
  presets: z.array(presetSchema).max(recordLimits.presets),
  folders: z.array(folderSchema).max(recordLimits.folders),
  chats: z.array(chatSchema).max(chatLimit),
})

function validateTranscripts(transcripts: Transcript[]) {
  const chatIds = new Set<string>()
  const messageIds = new Set<string>()
  for (const { chat, messages } of transcripts) {
    if (chatIds.has(chat.id)) throw new Error('duplicate_chat')
    chatIds.add(chat.id)
    const seen = new Set<string>()
    for (const message of messages) {
      // An earlier parent in the same chat is required, ruling out cycles.
      if (
        message.chatId !== chat.id ||
        messageIds.has(message.id) ||
        (message.parentId && !seen.has(message.parentId))
      ) {
        throw new Error('invalid_tree')
      }
      if (messageIds.size >= messageLimit) throw new Error('message_limit')
      messageIds.add(message.id)
      seen.add(message.id)
      if (message.status === 'streaming') message.status = 'interrupted'
      const files = new Set<string>()
      for (const file of message.attachments) {
        if (files.has(file.id)) throw new Error('duplicate_file')
        files.add(file.id)
        if (file.dataUrl) {
          const bytes = Buffer.from(file.dataUrl.split(',')[1], 'base64')
          if (bytes.length !== file.size || validateImage(bytes) !== file.mime) {
            throw new Error('invalid_image')
          }
        }
      }
    }
    if (chat.leaf && !seen.has(chat.leaf)) throw new Error('invalid_leaf')
  }
  return transcripts
}

export function createArchive(transcripts: Transcript[]) {
  const chats = validateTranscripts(transcripts).map(({ chat, messages }) => ({
    chat: publicChat.strip().parse(chat),
    messages: messages.map((message) => publicMessage.strip().parse(message)),
  }))
  const json = JSON.stringify(archiveSchema.parse({ format: 'NwkBox', version: 1, chats }))
  if (Buffer.byteLength(json) > archiveBytes) throw new Error('archive_too_large')
  return json
}

function checkFile(path: string, limit: number) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > limit) throw new Error('file_limit')
}

export function loadArchive(path: string) {
  try {
    checkFile(path, archiveBytes)
    const { chats } = archiveSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    return validateTranscripts(
      chats.map(({ chat, messages }) => ({
        chat: { ...chat, params: {}, draft: '' },
        messages,
      })),
    )
  } catch {
    throw new Error('invalid_archive')
  }
}

export function markdown({ chat, messages }: Transcript) {
  const byId = new Map(messages.map((message) => [message.id, message]))
  const blocks: string[] = []
  let cursor = chat.leaf
  while (cursor) {
    const message = byId.get(cursor)
    if (!message || blocks.length >= messages.length) throw new Error('invalid_tree')
    const parts = ['## ' + message.role + ' · ' + message.createdAt]
    if (message.reasoning) parts.push(message.reasoning)
    parts.push(message.text)
    if (message.sources?.length)
      parts.push(message.sources.map(({ url }, i) => `[${i + 1}] <${new URL(url).href}>`).join('\n\n'))
    for (const file of message.attachments) {
      parts.push(file.dataUrl ? '![](' + file.dataUrl + ')' : file.name + '\n\n' + file.text)
    }
    blocks.push(parts.join('\n\n'))
    cursor = message.parentId
  }
  return ['# ' + chat.title, ...blocks.reverse()].join('\n\n') + '\n'
}

function validateDestination(database: string, path: string) {
  const target = join(realpathSync(dirname(path)), basename(path)).toLowerCase()
  const db = realpathSync(database).toLowerCase()
  if (target === db || target.startsWith(db + '-') || dirname(target) === join(dirname(db), 'secrets')) {
    throw new Error('unsafe_destination')
  }
}

function atomicWrite(database: string, path: string, write: (temp: string) => void) {
  validateDestination(database, path)
  const temp = join(dirname(path), '.nwkbox-' + randomUUID())
  try {
    write(temp)
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function privatelyWrite(database: string, path: string, data: string) {
  atomicWrite(database, path, (temp) => writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true }))
}

// SQLite foreign keys only check child → parent. An incomplete message would
// disappear in readMessages' inner join, even if quick_check reports success.
function checkRecords(db: DatabaseSync) {
  for (const [table, limit] of Object.entries(recordLimits)) {
    if (Number(db.prepare('SELECT count(*) AS n FROM ' + table).get()?.n) > limit)
      throw new Error('snapshot_too_large')
  }
  const inconsistent = db
    .prepare(
      `
    SELECT 1 FROM messages m
      LEFT JOIN message_parts p ON p.message_id=m.id
      LEFT JOIN generation_runs g ON g.message_id=m.id
      WHERE p.message_id IS NULL OR (m.role='assistant') != (g.message_id IS NOT NULL)
    UNION ALL SELECT 1 FROM providers WHERE id IS NOT json_extract(config, '$.id')
    UNION ALL SELECT 1 FROM presets WHERE id IS NOT json_extract(config, '$.id')
    UNION ALL SELECT 1 FROM models WHERE id IS NOT json_extract(config, '$.id')
      OR provider_id IS NOT json_extract(config, '$.providerId')
      OR api_id IS NOT json_extract(config, '$.apiId')
    LIMIT 1
  `,
    )
    .get()
  if (inconsistent) throw new Error('invalid_snapshot')
}

export function writeSnapshot(db: DatabaseSync, database: string, path: string) {
  atomicWrite(database, path, (temp) => {
    checkRecords(db)
    // VACUUM accepts an empty file. Restrict access before the first page is written.
    writeFileSync(temp, '', { flag: 'wx', mode: 0o600 })
    db.prepare('VACUUM INTO ?').run(temp)
    if (lstatSync(temp).size > snapshotBytes) throw new Error('snapshot_too_large')
  })
}

function layout(db: DatabaseSync, asV2 = false) {
  const rows = db.prepare('SELECT type,name,sql,tbl_name FROM sqlite_schema ORDER BY type,name').all()
  return JSON.stringify(asV2 ? rows.filter((row) => row.tbl_name !== 'web_sources') : rows)
}

// Copy validated application records only. Never replace the active database
// with a supplied SQLite file, or run schema SQL from the backup.
export function readSnapshot(db: DatabaseSync, database: string, path: string) {
  validateDestination(database, path)
  checkFile(path, snapshotBytes)
  const source = new DatabaseSync(path, { readOnly: true })
  try {
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;')
    // Version 2 predates the optional links table. Compare against the exact old
    // layout without ever running migration SQL on the supplied snapshot.
    const version = source.prepare('PRAGMA user_version').get()?.user_version
    const legacy = version === 2
    if (
      (!legacy && version !== migrations.length) ||
      layout(source) !== layout(db, legacy) ||
      source.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
      source.prepare('PRAGMA foreign_key_check').get()
    ) {
      throw new Error('schema_mismatch')
    }
    checkRecords(source)
    const state = snapshotSchema.parse(readState(source))
    for (const provider of state.providers) validateProvider(provider)
    const transcripts = validateTranscripts(
      state.chats.map((chat) => ({
        chat,
        messages: z
          .array(messageSchema)
          .max(messageLimit)
          .parse(readMessages(source, chat.id, 'full', legacy)),
      })),
    )
    return { state, transcripts }
  } catch {
    throw new Error('invalid_snapshot')
  } finally {
    source.close()
  }
}
