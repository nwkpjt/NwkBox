import type { DatabaseSync } from 'node:sqlite'

// The attachment BLOB and its reference commit together. No filename from a
// message or imported archive is ever resolved as an operating system path.
export const migrations = [
  `
    CREATE TABLE providers (
      id TEXT PRIMARY KEY, secret_id TEXT NOT NULL UNIQUE, config TEXT NOT NULL
    ) STRICT;
    CREATE TABLE models (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
      api_id TEXT NOT NULL, config TEXT NOT NULL,
      UNIQUE(provider_id, api_id)
    ) STRICT;
    CREATE TABLE presets (id TEXT PRIMARY KEY, config TEXT NOT NULL) STRICT;
    CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
    CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id=1), config TEXT NOT NULL) STRICT;
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, updated_at TEXT NOT NULL,
      folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
      model_id TEXT REFERENCES models(id) ON DELETE SET NULL,
      preset_id TEXT REFERENCES presets(id) ON DELETE SET NULL,
      pinned INTEGER NOT NULL, archived INTEGER NOT NULL,
      draft TEXT NOT NULL, params TEXT NOT NULL, leaf TEXT,
      FOREIGN KEY (id, leaf) REFERENCES messages(chat_id, id) DEFERRABLE INITIALLY DEFERRED
    ) STRICT;
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      parent_id TEXT, role TEXT NOT NULL CHECK(role IN ('user','assistant')),
      created_at TEXT NOT NULL, excluded INTEGER NOT NULL,
      provider TEXT, model TEXT, status TEXT NOT NULL,
      UNIQUE(chat_id, id),
      FOREIGN KEY (chat_id, parent_id) REFERENCES messages(chat_id, id)
    ) STRICT;
    CREATE TABLE message_parts (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      text TEXT NOT NULL, reasoning TEXT NOT NULL
    ) STRICT;
    CREATE TABLE attachments (
      id TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
      text TEXT, image BLOB, PRIMARY KEY (message_id, id)
    ) STRICT;
    CREATE TABLE generation_runs (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      usage TEXT, error TEXT
    ) STRICT;
  `,
  `
    CREATE INDEX chats_updated ON chats(pinned DESC, updated_at DESC);
    CREATE INDEX messages_parent ON messages(chat_id, parent_id);
    CREATE VIRTUAL TABLE history_fts USING fts5(text, chat_id UNINDEXED, message_id UNINDEXED);
    INSERT INTO history_fts(rowid, text, chat_id) SELECT -rowid, title, id FROM chats;
    INSERT INTO history_fts(rowid, text, chat_id, message_id)
      SELECT m.rowid, p.text, m.chat_id, m.id FROM messages m JOIN message_parts p ON p.message_id=m.id;
  `,
  `
    CREATE TABLE web_sources (
      message_id TEXT PRIMARY KEY REFERENCES generation_runs(message_id) ON DELETE CASCADE,
      links TEXT NOT NULL
    ) STRICT;
  `,
]

export function migrate(db: DatabaseSync) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (!Number.isInteger(version) || version < 0 || version > migrations.length) {
    throw new Error('unsupported_schema')
  }
  for (let i = version; i < migrations.length; i++) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(migrations[i])
      db.exec('PRAGMA user_version=' + (i + 1))
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}
