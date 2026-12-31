import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { Attachment, Chat, Message, Model, Preset, Provider, State } from '../../shared/types'

function optional(value: SQLOutputValue) {
  return value === null ? undefined : String(value)
}

function configs<T>(db: DatabaseSync, table: 'providers' | 'models' | 'presets'): T[] {
  return db
    .prepare('SELECT config FROM ' + table + ' ORDER BY rowid')
    .all()
    .map((row) => JSON.parse(String(row.config)))
}

export function readChats(db: DatabaseSync): Chat[] {
  return db
    .prepare('SELECT * FROM chats ORDER BY pinned DESC, updated_at DESC')
    .all()
    .map((row) => ({
      id: String(row.id),
      title: String(row.title),
      updatedAt: String(row.updated_at),
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      draft: String(row.draft),
      params: JSON.parse(String(row.params)),
      leaf: optional(row.leaf),
      folderId: optional(row.folder_id),
      modelId: optional(row.model_id),
      presetId: optional(row.preset_id),
    }))
}

export function readState(db: DatabaseSync): State {
  const settings = db.prepare('SELECT config FROM settings WHERE id=1').get()
  if (!settings) throw new Error('missing_settings')
  return {
    providers: configs<Provider>(db, 'providers'),
    models: configs<Model>(db, 'models'),
    presets: configs<Preset>(db, 'presets'),
    settings: JSON.parse(String(settings.config)),
    folders: db
      .prepare('SELECT id,name FROM folders ORDER BY rowid')
      .all()
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
      })),
    chats: readChats(db),
  }
}

function attachment(row: Record<string, SQLOutputValue>): Attachment {
  const file: Attachment = {
    id: String(row.id),
    mime: String(row.mime),
    name: String(row.name),
    size: Number(row.size),
  }
  if (row.image instanceof Uint8Array) {
    const bytes = Buffer.from(row.image.buffer, row.image.byteOffset, row.image.byteLength)
    file.dataUrl = 'data:' + file.mime + ';base64,' + bytes.toString('base64')
  }
  if (typeof row.text === 'string') file.text = row.text
  return file
}

export function readMessageFiles(
  db: DatabaseSync,
  chatId: string,
  messageId: string,
  fileId?: string,
): Attachment[] {
  if (!db.prepare('SELECT 1 FROM messages WHERE chat_id=? AND id=?').get(chatId, messageId)) {
    throw new Error('invalid_message')
  }
  const query = db.prepare(
    `SELECT * FROM attachments WHERE message_id=? ${fileId === undefined ? '' : 'AND id=?'} ORDER BY rowid`,
  )
  const args = fileId === undefined ? [messageId] : [messageId, fileId]
  return Array.from(query.iterate(...args), attachment)
}

export function branch(history: Message[], leaf?: string): Message[] {
  const index = new Map(history.map((m) => [m.id, m]))
  const chain: Message[] = []
  while (leaf !== undefined) {
    const message = index.get(leaf)
    if (!message) throw new Error('invalid_tree')
    index.delete(leaf)
    chain.push(message)
    leaf = message.parentId
  }
  return chain.reverse()
}

// UNION drops already visited IDs, so branch() can report a cycle instead of SQLite looping.
const ancestors = `
  WITH RECURSIVE path(id, parent_id) AS (
    SELECT id,parent_id FROM messages WHERE chat_id=:chat AND id=:leaf
    UNION
    SELECT m.id,m.parent_id FROM path JOIN messages m ON m.id=path.parent_id WHERE m.chat_id=:chat
  )
`

type ReadMode = 'full' | 'timeline' | { leaf: string; preview: boolean }

export function readMessages(
  db: DatabaseSync,
  chatId: string,
  mode: ReadMode = 'full',
  legacy = false,
): Message[] {
  const context = typeof mode === 'object' ? mode : undefined
  // In SQLite, CROSS JOIN keeps path as the outer loop even for a short branch of a large chat.
  const source = context ? 'path CROSS JOIN messages m ON m.id=path.id' : 'messages m'
  const links = !legacy && !context
  const history: Message[] = db
    .prepare(
      `
    ${context ? ancestors : ''}
    SELECT m.*,p.text,p.reasoning,g.usage,g.error${links ? ',w.links' : ''} FROM ${source}
    JOIN message_parts p ON p.message_id=m.id
    LEFT JOIN generation_runs g ON g.message_id=m.id
    ${links ? 'LEFT JOIN web_sources w ON w.message_id=m.id' : ''}
    WHERE m.chat_id=:chat ${context ? '' : 'ORDER BY m.rowid'}
  `,
    )
    .all(context ? { chat: chatId, leaf: context.leaf } : { chat: chatId })
    .map((row) => ({
      id: String(row.id),
      chatId,
      parentId: optional(row.parent_id),
      role: row.role as Message['role'],
      createdAt: String(row.created_at),
      excluded: Boolean(row.excluded),
      model: optional(row.model),
      provider: optional(row.provider),
      status: row.status as Message['status'],
      text: String(row.text),
      reasoning: String(row.reasoning),
      attachments: [],
      ...(row.links ? { sources: JSON.parse(String(row.links)) } : {}),
      usage: row.usage ? JSON.parse(String(row.usage)) : undefined,
      error: row.error ? JSON.parse(String(row.error)) : undefined,
    }))

  const result = context ? branch(history, context.leaf) : history
  const targets = new Map(result.filter((m) => !context || !m.excluded).map((m) => [m.id, m]))
  if (!targets.size) return result

  const metadata = 'id,message_id,name,mime,size'
  const columns = mode === 'timeline' ? metadata : context?.preview ? metadata + ',text' : '*'
  // Order row IDs before fetching payloads to avoid sorting large BLOBs in a temporary table.
  const rows = db
    .prepare(
      `
    SELECT ${columns} FROM attachments WHERE rowid IN (
      SELECT rowid FROM attachments WHERE message_id IN (SELECT value FROM json_each(?))
    ) ORDER BY rowid
  `,
    )
    .iterate(JSON.stringify([...targets.keys()]))
  for (const row of rows) targets.get(String(row.message_id))?.attachments.push(attachment(row))
  return result
}
