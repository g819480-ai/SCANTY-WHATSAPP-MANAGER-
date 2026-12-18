
import pg from "pg";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000
});

pool.on("error", error => {
  console.error(
    "PostgreSQL idle connection error:",
    error.message
  );
});

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

async function retryStartup(operation) {
  let delay = 1000;

  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      return await operation();
    } catch (error) {
      console.error(
        `PostgreSQL startup attempt ${attempt} failed:`,
        error.message
      );

      if (attempt === 8) {
        throw error;
      }

      await sleep(delay);
      delay = Math.min(delay * 2, 30000);
    }
  }
}

export async function initializeDatabase() {
  await retryStartup(async () => {
    const client = await pool.connect();

    try {
      await client.query("SELECT 1");

      await client.query(`
        CREATE TABLE IF NOT EXISTS session_registry (
          id TEXT PRIMARY KEY,
          session_id TEXT UNIQUE,
          access_key_hash TEXT NOT NULL,
          session_name TEXT,
          phone_number TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          connected_at TIMESTAMPTZ
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          session_id TEXT,
          chat_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          sender TEXT,
          body TEXT NOT NULL,
          direction TEXT NOT NULL,
          timestamp BIGINT NOT NULL,
          is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
          media_mime_type TEXT,
          media_data BYTEA,
          media_kind TEXT,
          media_file_name TEXT,
          UNIQUE(session_id, chat_id, message_id)
        );

        ALTER TABLE messages
        ADD COLUMN IF NOT EXISTS media_mime_type TEXT;

        ALTER TABLE messages
        ADD COLUMN IF NOT EXISTS media_data BYTEA;

        ALTER TABLE messages
        ADD COLUMN IF NOT EXISTS media_kind TEXT;

        ALTER TABLE messages
        ADD COLUMN IF NOT EXISTS media_file_name TEXT;

        CREATE INDEX IF NOT EXISTS idx_messages_session_chat
        ON messages(session_id, chat_id, timestamp);

        CREATE INDEX IF NOT EXISTS idx_messages_session_time
        ON messages(session_id, timestamp);

        CREATE INDEX IF NOT EXISTS idx_messages_media
        ON messages(session_id, media_kind, timestamp)
        WHERE media_data IS NOT NULL;

        CREATE TABLE IF NOT EXISTS contacts (
          id TEXT PRIMARY KEY,
          session_id TEXT,
          contact_id TEXT NOT NULL,
          name TEXT,
          notify TEXT,
          verified_name TEXT,
          updated_at TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE(session_id, contact_id)
        );

        CREATE INDEX IF NOT EXISTS idx_contacts_session
        ON contacts(session_id, contact_id);

        CREATE TABLE IF NOT EXISTS wa_auth_state (
          session_id TEXT NOT NULL,
          key_type TEXT NOT NULL,
          key_id TEXT NOT NULL,
          encrypted_value TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY(session_id, key_type, key_id)
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_status
        ON session_registry(status);
      `);

      console.log(
        "PostgreSQL connected and schema initialized."
      );
    } finally {
      client.release();
    }
  });
}

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function closeDatabase() {
  await pool.end();
}

export default pool;
