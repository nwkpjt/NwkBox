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

export function readMessages(db: DatabaseSync, chatId: string): Message[] {
  const files = new Map<string, Attachment[]>()
  const rows = db
    .prepare(
      `
    SELECT a.* FROM attachments a JOIN messages m ON m.id=a.message_id
    WHERE m.chat_id=? ORDER BY a.rowid
  `,
    )
    .all(chatId)
  for (const row of rows) {
    const messageId = String(row.message_id)
    const list = files.get(messageId) ?? []
    const attachment: Attachment = {
      id: String(row.id),
      mime: String(row.mime),
      name: String(row.name),
      size: Number(row.size),
    }
    if (row.image instanceof Uint8Array) {
      attachment.dataUrl = 'data:' + attachment.mime + ';base64,' + Buffer.from(row.image).toString('base64')
    }
    if (row.text !== null) attachment.text = String(row.text)
    list.push(attachment)
    files.set(messageId, list)
  }
  return db
    .prepare(
      `
    SELECT m.*,p.text,p.reasoning,g.usage,g.error FROM messages m
    JOIN message_parts p ON p.message_id=m.id
    LEFT JOIN generation_runs g ON g.message_id=m.id
    WHERE m.chat_id=? ORDER BY m.rowid
  `,
    )
    .all(chatId)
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
      attachments: files.get(String(row.id)) ?? [],
      usage: row.usage ? JSON.parse(String(row.usage)) : undefined,
      error: row.error ? JSON.parse(String(row.error)) : undefined,
    }))
}
