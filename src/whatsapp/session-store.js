
import crypto from "node:crypto";
import db from "../db.js";

// The database schema is created by src/db.js.

function hashKey(key) {
  return crypto
    .createHash("sha256")
    .update(key)
    .digest();
}

function verifyHash(key, storedHex) {
  if (!key || !storedHex) return false;

  const supplied = hashKey(key);
  const stored = Buffer.from(storedHex, "hex");

  return (
    stored.length === supplied.length &&
    crypto.timingSafeEqual(stored, supplied)
  );
}

// Create a pending connection attempt.
// No public SCN Session ID is generated yet.
export function createSession() {
  const id = crypto.randomUUID();
  const accessKey = crypto.randomBytes(32).toString("hex");

  const accessKeyHash = hashKey(accessKey).toString("hex");

  db.prepare(`
    INSERT INTO session_registry (
      id,
      session_id,
      access_key_hash,
      status
    )
    VALUES (?, NULL, ?, 'pending')
  `).run(id, accessKeyHash);

  return {
    id,
    accessKey,
    status: "pending"
  };
}

// Authenticate a pending session using its private key.
export function verifyPendingSessionKey(id, accessKey) {
  const session = db.prepare(`
    SELECT access_key_hash
    FROM session_registry
    WHERE id = ?
  `).get(id);

  if (!session) return false;

  return verifyHash(accessKey, session.access_key_hash);
}

// Authenticate an established session.
export function verifySessionKey(sessionId, accessKey) {
  const session = db.prepare(`
    SELECT access_key_hash
    FROM session_registry
    WHERE session_id = ?
  `).get(sessionId);

  if (!session) return false;

  return verifyHash(accessKey, session.access_key_hash);
}

// Generate the public Session ID only after WhatsApp connects.
export function markSessionConnected(id, phoneNumber = null) {
  const session = db.prepare(`
    SELECT session_id
    FROM session_registry
    WHERE id = ?
  `).get(id);

  if (!session) {
    throw new Error("Pending session not found.");
  }

  let sessionId = session.session_id;

  if (!sessionId) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate =
        "SCN-" +
        crypto.randomBytes(5).toString("hex").toUpperCase();

      try {
        db.prepare(`
          UPDATE session_registry
          SET session_id = ?,
              status = 'connected',
              phone_number = ?,
              connected_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(candidate, phoneNumber, id);

        sessionId = candidate;
        break;
      } catch (error) {
        if (!String(error.message).includes("UNIQUE")) {
          throw error;
        }
      }
    }

    if (!sessionId) {
      throw new Error("Could not generate a unique Session ID.");
    }
  } else {
    db.prepare(`
      UPDATE session_registry
      SET status = 'connected',
          phone_number = ?,
          connected_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(phoneNumber, id);
  }

  return sessionId;
}

export function updateSessionStatus(id, status) {
  return db.prepare(`
    UPDATE session_registry
    SET status = ?
    WHERE id = ?
  `).run(status, id);
}

export function getSession(sessionId) {
  return db.prepare(`
    SELECT id, session_id, session_name,
           phone_number, status, created_at, connected_at
    FROM session_registry
    WHERE session_id = ?
  `).get(sessionId);
}

export function getSessionByInternalId(id) {
  return db.prepare(`
    SELECT id, session_id, session_name,
           phone_number, status, created_at, connected_at
    FROM session_registry
    WHERE id = ?
  `).get(id);
}

export function listSessions() {
  return db.prepare(`
    SELECT id, session_id, session_name,
           phone_number, status, created_at, connected_at
    FROM session_registry
    WHERE session_id IS NOT NULL
    ORDER BY created_at DESC
  `).all();
}
