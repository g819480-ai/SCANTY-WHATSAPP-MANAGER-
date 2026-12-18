
import crypto from "node:crypto";
import { query } from "../db-postgres.js";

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

// Create a pending session.
// The public SCN ID is generated only after WhatsApp connects.
export async function createSession() {
  const id = crypto.randomUUID();
  const accessKey = crypto.randomBytes(32).toString("hex");
  const accessKeyHash = hashKey(accessKey).toString("hex");

  await query(
    `INSERT INTO session_registry (
      id,
      session_id,
      access_key_hash,
      status
    ) VALUES ($1, NULL, $2, 'pending')`,
    [id, accessKeyHash]
  );

  return {
    id,
    accessKey,
    status: "pending"
  };
}

// Verify a pending session's private access key.
export async function verifyPendingSessionKey(id, accessKey) {
  const result = await query(
    `SELECT access_key_hash
     FROM session_registry
     WHERE id = $1`,
    [id]
  );

  const session = result.rows[0];

  if (!session) return false;

  return verifyHash(accessKey, session.access_key_hash);
}

// Verify an established session's private access key.
export async function verifySessionKey(sessionId, accessKey) {
  const result = await query(
    `SELECT access_key_hash
     FROM session_registry
     WHERE session_id = $1`,
    [sessionId]
  );

  const session = result.rows[0];

  if (!session) return false;

  return verifyHash(accessKey, session.access_key_hash);
}

// Generate the public Session ID after WhatsApp connects.
export async function markSessionConnected(
  id,
  phoneNumber = null
) {
  const existing = await query(
    `SELECT session_id
     FROM session_registry
     WHERE id = $1`,
    [id]
  );

  if (!existing.rows[0]) {
    throw new Error("Pending session not found.");
  }

  let sessionId = existing.rows[0].session_id;

  if (!sessionId) {
    let connected = false;

    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate =
        "SCN-" +
        crypto.randomBytes(5).toString("hex").toUpperCase();

      try {
        const result = await query(
          `UPDATE session_registry
           SET session_id = $1,
               status = 'connected',
               phone_number = $2,
               connected_at = NOW()
           WHERE id = $3
             AND session_id IS NULL
           RETURNING session_id`,
          [candidate, phoneNumber, id]
        );

        if (result.rows[0]) {
          sessionId = result.rows[0].session_id;
          connected = true;
          break;
        }

        // Another operation may have assigned the ID.
        const latest = await query(
          `SELECT session_id
           FROM session_registry
           WHERE id = $1`,
          [id]
        );

        if (!latest.rows[0]) {
          throw new Error("Pending session not found.");
        }

        if (latest.rows[0].session_id) {
          sessionId = latest.rows[0].session_id;
          connected = true;
          break;
        }
      } catch (error) {
        if (error.code !== "23505") {
          throw error;
        }
      }
    }

    if (!connected) {
      throw new Error("Could not generate a unique Session ID.");
    }
  }

  await query(
    `UPDATE session_registry
     SET status = 'connected',
         phone_number = $1,
         connected_at = NOW()
     WHERE id = $2`,
    [phoneNumber, id]
  );

  return sessionId;
}

// Update connection status.
export async function updateSessionStatus(id, status) {
  return query(
    `UPDATE session_registry
     SET status = $1
     WHERE id = $2`,
    [status, id]
  );
}

// Get a session by its public Session ID.
export async function getSession(sessionId) {
  const result = await query(
    `SELECT id, session_id, session_name,
            phone_number, status, created_at, connected_at
     FROM session_registry
     WHERE session_id = $1`,
    [sessionId]
  );

  return result.rows[0] || null;
}

// Get a session by its internal ID.
export async function getSessionByInternalId(id) {
  const result = await query(
    `SELECT id, session_id, session_name,
            phone_number, status, created_at, connected_at
     FROM session_registry
     WHERE id = $1`,
    [id]
  );

  return result.rows[0] || null;
}

// List established sessions only.
export async function listSessions() {
  const result = await query(
    `SELECT id, session_id, session_name,
            phone_number, status, created_at, connected_at
     FROM session_registry
     WHERE session_id IS NOT NULL
     ORDER BY created_at DESC`
  );

  return result.rows;
}

export async function listReconnectableSessions() {
  const result = await query(
    `SELECT id, session_id, phone_number, status
     FROM session_registry
     WHERE status = 'connected'
       AND session_id IS NOT NULL
     ORDER BY created_at ASC`
  );

  return result.rows;
}

