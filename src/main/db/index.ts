import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Chat, Folder, Message, Model, Preset, Provider, SearchHit, Settings } from '../../shared/types'
import { migrate } from './migrations'
import { readChats, readMessageFiles, readMessages, readState } from './read'
import {
  writeSnapshot,
  createArchive,
  loadArchive,
  markdown,
  privatelyWrite,
  readSnapshot,
  type Transcript,
} from './transfer'

export class Store {
  private readonly db: DatabaseSync
  private readonly filename: string
  private preview: Transcript[] = []

  constructor(root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!lstatSync(root).isDirectory()) throw new Error('unsafe_profile')
    if (process.platform !== 'win32') chmodSync(root, 0o700)
    this.filename = join(root, 'nwkbox.sqlite')
    const existing = lstatSync(this.filename, { throwIfNoEntry: false })
    if (existing && !existing.isFile()) throw new Error('unsafe_profile')
    this.db = new DatabaseSync(this.filename)
    try {
      if (process.platform !== 'win32') chmodSync(this.filename, 0o600)
      this.db.exec(`
        PRAGMA foreign_keys=ON;
        PRAGMA journal_mode=WAL;
        PRAGMA secure_delete=ON;
        PRAGMA trusted_schema=OFF;
        PRAGMA busy_timeout=3000;
      `)
      migrate(this.db)
      if (!this.db.prepare('SELECT id FROM settings').get()) this.transaction(() => this.defaults())
      this.db.exec("UPDATE messages SET status='interrupted' WHERE status='streaming'")
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private defaults() {
    this.saveSettings({
      lang: 'ru',
      theme: 'dark',
      onboarded: false,
      send: 'enter',
      relativeTime: true,
      sidebarWidth: 264,
    })
    this.saveProvider({
      id: randomUUID(),
      name: 'NWKAI.STORE',
      baseUrl: 'https://api.nwkai.store/v1',
      modelsPath: '/models',
      maxField: 'max_tokens',
      includeUsage: false,
      reasoningFields: ['reasoning_content', 'reasoning'],
      connectTimeout: 15,
      firstTimeout: 300,
      idleTimeout: 120,
      allowHttp: false,
    })
  }

  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  state() {
    return readState(this.db)
  }

  saveSettings(settings: Settings) {
    this.db.prepare('INSERT OR REPLACE INTO settings(id,config) VALUES(1,?)').run(JSON.stringify(settings))
  }

  saveProvider(provider: Provider, rotateSecret = false) {
    // A different destination never inherits credentials from an existing provider.
    this.db
      .prepare(
        `
      INSERT INTO providers(id, secret_id, config) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        secret_id = CASE WHEN ?=0 AND json_extract(config, '$.baseUrl') = json_extract(excluded.config, '$.baseUrl')
          THEN secret_id ELSE excluded.secret_id END,
        config=excluded.config
    `,
      )
      .run(provider.id, randomUUID(), JSON.stringify(provider), Number(rotateSecret))
  }

  secretId(providerId: string) {
    const row = this.db.prepare('SELECT secret_id FROM providers WHERE id=?').get(providerId)
    if (!row) throw new Error('provider_missing')
    return String(row.secret_id)
  }

  saveModel(model: Model) {
    this.db
      .prepare(
        `
      INSERT INTO models(id,provider_id,api_id,config) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET config=excluded.config,
        provider_id=excluded.provider_id, api_id=excluded.api_id
    `,
      )
      .run(model.id, model.providerId, model.apiId, JSON.stringify(model))
  }

  savePreset(preset: Preset) {
    this.db
      .prepare(
        `
      INSERT INTO presets(id,config) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET config=excluded.config
    `,
      )
      .run(preset.id, JSON.stringify(preset))
  }

  saveFolder(folder: Folder) {
    this.db
      .prepare(
        `
      INSERT INTO folders(id,name) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name
    `,
      )
      .run(folder.id, folder.name)
  }

  removeProvider(id: string) {
    this.db.prepare('DELETE FROM providers WHERE id=?').run(id)
  }

  removeModel(id: string) {
    this.db.prepare('DELETE FROM models WHERE id=?').run(id)
  }

  removeFolder(id: string) {
    this.db.prepare('DELETE FROM folders WHERE id=?').run(id)
  }

  removePreset(id: string) {
    this.db.prepare('DELETE FROM presets WHERE id=?').run(id)
  }

  // Typing must never write an old title, model or branch back to the chat.
  saveDraft(id: string, text: string) {
    const result = this.db.prepare('UPDATE chats SET draft=? WHERE id=?').run(text, id)
    if (!result.changes) throw new Error('invalid_chat')
  }

  saveChat(chat: Chat) {
    this.transaction(() => {
      const previous = this.db.prepare('SELECT title FROM chats WHERE id=?').get(chat.id)
      this.db
        .prepare(
          `
        INSERT INTO chats(id,title,updated_at,folder_id,model_id,preset_id,pinned,archived,draft,params,leaf)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
          title=excluded.title, updated_at=excluded.updated_at, folder_id=excluded.folder_id,
          model_id=excluded.model_id, preset_id=excluded.preset_id, pinned=excluded.pinned,
          archived=excluded.archived, draft=excluded.draft, params=excluded.params, leaf=excluded.leaf
      `,
        )
        .run(
          chat.id,
          chat.title,
          chat.updatedAt,
          chat.folderId ?? null,
          chat.modelId ?? null,
          chat.presetId ?? null,
          Number(chat.pinned),
          Number(chat.archived),
          chat.draft,
          JSON.stringify(chat.params),
          chat.leaf ?? null,
        )
      // Only a new or renamed chat changes the title index.
      if (previous?.title === chat.title) return
      // Negative row IDs belong to chat titles, positive ones to messages.
      this.db
        .prepare(
          `
        INSERT OR REPLACE INTO history_fts(rowid,text,chat_id) SELECT -rowid,title,id FROM chats WHERE id=?
      `,
        )
        .run(chat.id)
    })
  }

  removeChat(id: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM history_fts WHERE chat_id=?').run(id)
      this.db.prepare('DELETE FROM chats WHERE id=?').run(id)
      this.db
        .prepare(
          `
        UPDATE settings SET config=json_remove(config,'$.lastChat') WHERE json_extract(config,'$.lastChat')=?
      `,
        )
        .run(id)
    })
  }

  messages(chatId: string) {
    return readMessages(this.db, chatId)
  }

  timeline(chatId: string) {
    return readMessages(this.db, chatId, 'timeline')
  }

  messageFiles(chatId: string, messageId: string, fileId?: string) {
    return readMessageFiles(this.db, chatId, messageId, fileId)
  }

  contextMessages(chatId: string, leaf: string | undefined, preview: boolean) {
    return leaf === undefined ? [] : readMessages(this.db, chatId, { leaf, preview })
  }

  setExcluded(chatId: string, messageId: string, excluded: boolean) {
    return (
      this.db
        .prepare("UPDATE messages SET excluded=? WHERE chat_id=? AND id=? AND status!='streaming'")
        .run(Number(excluded), chatId, messageId).changes !== 0
    )
  }

  putMessage(message: Message) {
    this.transaction(() => {
      const result = this.db
        .prepare(
          `
        INSERT INTO messages(id,chat_id,parent_id,role,created_at,excluded,provider,model,status)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET excluded=excluded.excluded, status=excluded.status
          WHERE messages.chat_id=excluded.chat_id AND messages.parent_id IS excluded.parent_id
            AND messages.role=excluded.role
      `,
        )
        .run(
          message.id,
          message.chatId,
          message.parentId ?? null,
          message.role,
          message.createdAt,
          Number(message.excluded),
          message.provider ?? null,
          message.model ?? null,
          message.status,
        )
      if (!result.changes) throw new Error('message_identity_mismatch')
      this.db
        .prepare('INSERT OR REPLACE INTO message_parts(message_id,text,reasoning) VALUES(?,?,?)')
        .run(message.id, message.text, message.reasoning)
      this.db
        .prepare(
          `
        INSERT OR REPLACE INTO history_fts(rowid,text,chat_id,message_id)
          SELECT rowid,?,chat_id,id FROM messages WHERE id=?
      `,
        )
        .run(message.text, message.id)
      if (message.role === 'assistant') {
        this.db
          .prepare('INSERT OR REPLACE INTO generation_runs(message_id,usage,error) VALUES(?,?,?)')
          .run(message.id, JSON.stringify(message.usage) ?? null, JSON.stringify(message.error) ?? null)
        // Replacing the run cascades to its old links in this same transaction.
        if (message.sources) {
          this.db
            .prepare('INSERT INTO web_sources(message_id,links) VALUES(?,?)')
            .run(message.id, JSON.stringify(message.sources))
        }
      }
      this.db.prepare('DELETE FROM attachments WHERE message_id=?').run(message.id)
      for (const file of message.attachments) {
        const image = file.dataUrl ? Buffer.from(file.dataUrl.split(',')[1], 'base64') : null
        this.db
          .prepare(
            `
          INSERT INTO attachments(id,message_id,name,size,mime,text,image) VALUES(?,?,?,?,?,?,?)
        `,
          )
          .run(file.id, message.id, file.name, file.size, file.mime, file.text ?? null, image)
      }
    })
  }

  search(query: string): SearchHit[] {
    const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 32)
    if (!words?.length) return []
    const expression = words.map((word) => '"' + word + '"*').join(' AND ')
    return this.db
      .prepare(
        `
      SELECT chat_id, message_id, snippet(history_fts,0,'','','…',20) AS snippet
      FROM history_fts WHERE history_fts MATCH ? ORDER BY rank LIMIT 100
    `,
      )
      .all(expression)
      .map((row) => ({
        chatId: String(row.chat_id),
        messageId: row.message_id ? String(row.message_id) : undefined,
        snippet: String(row.snippet).slice(0, 512),
      }))
  }

  clearHistory() {
    this.transaction(() => {
      this.db.exec(`
        DELETE FROM history_fts;
        DELETE FROM chats;
        DELETE FROM folders;
        UPDATE settings SET config=json_remove(config,'$.lastChat');
      `)
      this.preview = []
    })
  }

  private clear() {
    this.clearHistory()
    this.db.exec('DELETE FROM providers; DELETE FROM presets; DELETE FROM settings;')
  }

  reset() {
    this.transaction(() => {
      this.clear()
      this.defaults()
    })
  }

  backup(path: string) {
    writeSnapshot(this.db, this.filename, path)
  }

  restore(path: string) {
    const { state, transcripts } = readSnapshot(this.db, this.filename, path)
    this.transaction(() => {
      this.clear()
      this.saveSettings(state.settings)
      for (const provider of state.providers) this.saveProvider(provider)
      for (const model of state.models) this.saveModel(model)
      for (const folder of state.folders) this.saveFolder(folder)
      for (const preset of state.presets) this.savePreset(preset)
      for (const { chat, messages } of transcripts) {
        this.saveChat(chat)
        for (const message of messages) this.putMessage(message)
      }
    })
  }

  private transcripts(ids: string[]) {
    const chats = new Map(readChats(this.db).map((chat) => [chat.id, chat]))
    return ids.map((id) => {
      const chat = chats.get(id)
      if (!chat) throw new Error('chat_missing')
      return { chat, messages: this.messages(id) }
    })
  }

  exportMarkdown(path: string, chatId: string) {
    privatelyWrite(this.filename, path, markdown(this.transcripts([chatId])[0]))
  }

  exportJSON(path: string, chatIds: string[]) {
    const archive = createArchive(this.transcripts(chatIds))
    privatelyWrite(this.filename, path, archive)
  }

  previewImport(path: string) {
    this.preview = []
    this.preview = loadArchive(path)
    return this.preview.map(({ chat, messages }) => ({
      id: chat.id,
      title: chat.title,
      count: messages.length,
    }))
  }

  importChats(ids: string[]): string[] {
    const requested = new Set(ids)
    const selected = this.preview.filter((item) => requested.has(item.chat.id))
    if (!selected.length || selected.length !== ids.length) throw new Error('import_selection')
    const result = this.transaction(() =>
      selected.map(({ chat, messages }) => {
        const chatId = randomUUID()
        const remap = new Map(messages.map((m) => [m.id, randomUUID()]))
        this.saveChat({ ...chat, id: chatId, leaf: chat.leaf && remap.get(chat.leaf) })
        for (const message of messages) {
          this.putMessage({
            ...message,
            chatId,
            id: remap.get(message.id)!,
            parentId: message.parentId && remap.get(message.parentId),
            attachments: message.attachments.map((file) => ({ ...file, id: randomUUID() })),
          })
        }
        return chatId
      }),
    )
    this.preview = []
    return result
  }

  close() {
    this.db.close()
  }
}
