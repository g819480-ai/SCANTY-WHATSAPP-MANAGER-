
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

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

function tableExists(name) {
  return Boolean(
    db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name = ?
    `).get(name)
  );
}

function columns(name) {
  return tableExists(name)
    ? db.pragma(`table_info(${name})`)
    : [];
}

function hasColumn(name, column) {
  return columns(name).some(item => item.name === column);
}

const migrate = db.transaction(() => {
  // Preserve old session registry if its schema cannot support
  // pending sessions without a public Session ID.
  if (tableExists("session_registry")) {
    const info = columns("session_registry");
    const sessionIdColumn = info.find(c => c.name === "session_id");

    if (!sessionIdColumn || sessionIdColumn.notnull === 1) {
      if (!tableExists("legacy_session_registry")) {
        db.exec(`
          ALTER TABLE session_registry
          RENAME TO legacy_session_registry
        `);
      } else {
        db.exec(`DROP TABLE session_registry`);
      }
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS session_registry (
      id TEXT PRIMARY KEY,
      session_id TEXT UNIQUE,
      access_key_hash TEXT NOT NULL,
      session_name TEXT,
      phone_number TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      connected_at TEXT
    );
  `);

  // Preserve the original messages table before replacing its schema.
  if (tableExists("messages")) {
    const info = columns("messages");
    const userColumn = info.find(c => c.name === "user_id");

    if (
      !hasColumn("messages", "session_id") ||
      (userColumn && userColumn.notnull === 1)
    ) {
      if (!tableExists("legacy_messages")) {
        db.exec(`
          ALTER TABLE messages RENAME TO legacy_messages
        `);
      } else {
        throw new Error(
          "Both old and legacy message tables exist. Manual migration required."
        );
      }
    }
  }

  // Preserve the original contacts table before replacing its schema.
  if (tableExists("contacts")) {
    const info = columns("contacts");
    const userColumn = info.find(c => c.name === "user_id");

    if (
      !hasColumn("contacts", "session_id") ||
      (userColumn && userColumn.notnull === 1)
    ) {
      if (!tableExists("legacy_contacts")) {
        db.exec(`
          ALTER TABLE contacts RENAME TO legacy_contacts
        `);
      } else {
        throw new Error(
          "Both old and legacy contact tables exist. Manual migration required."
        );
      }
    }
  }

  // New session-based message storage.
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      chat_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sender TEXT,
      body TEXT NOT NULL,
      direction TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_unique
    ON messages(session_id, chat_id, message_id);

    CREATE INDEX IF NOT EXISTS idx_messages_session_chat
    ON messages(session_id, chat_id, timestamp);

    CREATE INDEX IF NOT EXISTS idx_messages_session_time
    ON messages(session_id, timestamp);
  `);

  // New session-based contact storage.
  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      contact_id TEXT NOT NULL,
      name TEXT,
      notify TEXT,
      verified_name TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_unique
    ON contacts(session_id, contact_id);

    CREATE INDEX IF NOT EXISTS idx_contacts_session
    ON contacts(session_id, contact_id);
  `);

  // Copy old session records into the new registry.
  if (tableExists("legacy_session_registry")) {
    const oldColumns = columns("legacy_session_registry");

    if (
      oldColumns.some(c => c.name === "id") &&
      oldColumns.some(c => c.name === "access_key_hash")
    ) {
      const rows = db.prepare(`
        SELECT * FROM legacy_session_registry
      `).all();

      const insert = db.prepare(`
        INSERT OR IGNORE INTO session_registry (
          id, session_id, access_key_hash, session_name,
          phone_number, status, created_at, connected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const row of rows) {
        insert.run(
          row.id,
          row.session_id || null,
          row.access_key_hash,
          row.session_name || null,
          row.phone_number || null,
          row.status || "disconnected",
          row.created_at || new Date().toISOString(),
          row.connected_at || null
        );
      }
    }
  }

  // Copy old user sessions without deleting their original records.
  if (tableExists("whatsapp_sessions")) {
    const oldColumns = columns("whatsapp_sessions");

    if (
      oldColumns.some(c => c.name === "id") &&
      oldColumns.some(c => c.name === "user_id")
    ) {
      const rows = db.prepare(`
        SELECT * FROM whatsapp_sessions
      `).all();

      const insert = db.prepare(`
        INSERT OR IGNORE INTO session_registry (
          id, session_id, access_key_hash, session_name, status
        ) VALUES (?, ?, ?, ?, ?)
      `);

      for (const row of rows) {
        const existing = db.prepare(`
          SELECT id FROM session_registry WHERE id = ?
        `).get(row.id);

        if (existing) continue;

        insert.run(
          row.id,
          null,
          "LEGACY_ACCESS_REQUIRES_RELINK",
          "Legacy session",
          row.status || "disconnected"
        );
      }
    }
  }

  // Preserve old message history in the new table.
  if (tableExists("legacy_messages")) {
    const oldColumns = columns("legacy_messages");
    const names = new Set(oldColumns.map(c => c.name));

    const required = [
      "id", "chat_id", "message_id", "body",
      "direction", "timestamp"
    ];

    if (required.every(name => names.has(name))) {
      const rows = db.prepare(`
        SELECT * FROM legacy_messages
      `).all();

      const insert = db.prepare(`
        INSERT OR IGNORE INTO messages (
          id, session_id, chat_id, message_id, sender,
          body, direction, timestamp, is_deleted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const row of rows) {
        insert.run(
          row.id,
          null,
          row.chat_id,
          row.message_id,
          row.sender || null,
          row.body,
          row.direction,
          row.timestamp,
          row.is_deleted || 0
        );
      }
    }
  }

  // Preserve old contacts in the new table.
  if (tableExists("legacy_contacts")) {
    const oldColumns = columns("legacy_contacts");
    const names = new Set(oldColumns.map(c => c.name));

    if (names.has("id") && names.has("contact_id")) {
      const rows = db.prepare(`
        SELECT * FROM legacy_contacts
      `).all();

      const insert = db.prepare(`
        INSERT OR IGNORE INTO contacts (
          id, session_id, contact_id, name,
          notify, verified_name, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      for (const row of rows) {
        insert.run(
          row.id,
          null,
          row.contact_id,
          row.name || null,
          row.notify || null,
          row.verified_name || null,
          row.updated_at || null
        );
      }
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_status
    ON session_registry(status);
  `);
});

migrate();

export default db;
