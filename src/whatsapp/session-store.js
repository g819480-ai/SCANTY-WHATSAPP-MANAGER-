
import crypto from "crypto";
import db from "../db.js";

// Create an independent registry without deleting existing data.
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

  CREATE INDEX IF NOT EXISTS idx_session_registry_status
  ON session_registry(status);
`);

export function createSession() {
  const id = crypto.randomUUID();

  const sessionId =
    "SCN-" + crypto.randomBytes(5).toString("hex").toUpperCase();

  // This secret is shown only once when the session is created.
  const accessKey = crypto.randomBytes(32).toString("hex");

  const accessKeyHash = crypto
    .createHash("sha256")
    .update(accessKey)
    .digest("hex");

  db.prepare(`
    INSERT INTO session_registry (
      id,
      session_id,
      access_key_hash,
      status
    )
    VALUES (?, ?, ?, 'pending')
  `).run(id, sessionId, accessKeyHash);

  return {
    id,
    sessionId,
    accessKey
  };
}

export function verifySessionKey(sessionId, accessKey) {
  if (!sessionId || !accessKey) return false;

  const session = db.prepare(`
    SELECT access_key_hash
    FROM session_registry
    WHERE session_id = ?
  `).get(sessionId);

  if (!session) return false;

  const suppliedHash = crypto
    .createHash("sha256")
    .update(accessKey)
    .digest();

  const storedHash = Buffer.from(
    session.access_key_hash,
    "hex"
  );

  return storedHash.length === suppliedHash.length &&
    crypto.timingSafeEqual(storedHash, suppliedHash);
}

export function markSessionConnected(id, phoneNumber = null) {
  return db.prepare(`
    UPDATE session_registry
    SET status = 'connected',
        phone_number = ?,
        connected_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(phoneNumber, id);
}

export function getSession(sessionId) {
  return db.prepare(`
    SELECT id, session_id, session_name,
           phone_number, status, created_at, connected_at
    FROM session_registry
    WHERE session_id = ?
  `).get(sessionId);
}

export function listSessions() {
  return db.prepare(`
    SELECT id, session_id, session_name,
           phone_number, status, created_at, connected_at
    FROM session_registry
    ORDER BY created_at DESC
  `).all();
}
