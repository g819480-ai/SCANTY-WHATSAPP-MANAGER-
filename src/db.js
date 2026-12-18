
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const dbPath = path.resolve(
  process.env.DATABASE_PATH || "./data/scanty.db"
);

fs.mkdirSync(path.dirname(dbPath), {
  recursive: true,
  mode: 0o700
});

const db = new Database(dbPath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS session_registry (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE,
    access_key_hash TEXT NOT NULL,
    session_name TEXT,
    phone_number TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    connected_at TEXT
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    user_id TEXT,
    chat_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sender TEXT,
    body TEXT NOT NULL,
    direction TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    user_id TEXT,
    contact_id TEXT NOT NULL,
    name TEXT,
    notify TEXT,
    verified_name TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_status
  ON session_registry(status);

  CREATE INDEX IF NOT EXISTS idx_messages_session_chat
  ON messages(session_id, chat_id, timestamp);

  CREATE INDEX IF NOT EXISTS idx_messages_session_time
  ON messages(session_id, timestamp);

  CREATE INDEX IF NOT EXISTS idx_contacts_session
  ON contacts(session_id, contact_id);
`);

// Migrate legacy user-based sessions into the new registry.
// Preserve existing records rather than deleting them.
const legacySessions = db.prepare(`
  SELECT id, user_id, status
  FROM whatsapp_sessions
`).all().filter(session => session.user_id);

const insertSession = db.prepare(`
  INSERT OR IGNORE INTO session_registry (
    id,
    session_id,
    access_key_hash,
    session_name,
    status
  ) VALUES (?, ?, ?, ?, ?)
`);

const updateMessages = db.prepare(`
  UPDATE messages
  SET session_id = ?
  WHERE user_id = ? AND session_id IS NULL
`);

const updateContacts = db.prepare(`
  UPDATE contacts
  SET session_id = ?
  WHERE user_id = ? AND session_id IS NULL
`);

const migrate = db.transaction(() => {
  for (const legacy of legacySessions) {
    const sessionId = "SCN-" +
      crypto.randomBytes(5).toString("hex").toUpperCase();

    const inaccessibleLegacyKeyHash = crypto
      .createHash("sha256")
      .update(crypto.randomBytes(32))
      .digest("hex");

    insertSession.run(
      legacy.id,
      sessionId,
      inaccessibleLegacyKeyHash,
      "Migrated session",
      legacy.status || "disconnected"
    );

    const session = db.prepare(`
      SELECT session_id
      FROM session_registry
      WHERE id = ?
    `).get(legacy.id);

    if (session) {
      updateMessages.run(session.session_id, legacy.user_id);
      updateContacts.run(session.session_id, legacy.user_id);
    }
  }
});

if (db.prepare(`
  SELECT name FROM sqlite_master
  WHERE type = 'table' AND name = 'whatsapp_sessions'
`).get()) {
  migrate();
}

export default db;
