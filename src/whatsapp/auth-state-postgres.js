
import crypto from "node:crypto";

import {
  BufferJSON,
  initAuthCreds,
  proto
} from "@whiskeysockets/baileys";

import { query } from "../db-postgres.js";

const ALGORITHM = "aes-256-gcm";

export function validateAuthEncryptionKey() {
  const value = process.env.WA_AUTH_ENCRYPTION_KEY;

  if (!value) {
    throw new Error(
      "WA_AUTH_ENCRYPTION_KEY is missing. Add it to Render environment variables."
    );
  }

  const key = Buffer.from(value, "base64");

  if (
    key.length !== 32 ||
    key.toString("base64") !== value.trim()
  ) {
    throw new Error(
      "WA_AUTH_ENCRYPTION_KEY must be a valid Base64-encoded 32-byte key."
    );
  }

  return true;
}

function getEncryptionKey() {
  validateAuthEncryptionKey();

  return Buffer.from(
    process.env.WA_AUTH_ENCRYPTION_KEY.trim(),
    "base64"
  );
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv(
    ALGORITHM,
    getEncryptionKey(),
    iv
  );

  const plaintext = Buffer.from(
    JSON.stringify(value, BufferJSON.replacer),
    "utf8"
  );

  const encrypted = Buffer.concat([
    cipher.update(plaintext),
    cipher.final()
  ]);

  const tag = cipher.getAuthTag();

  return [
    iv.toString("base64"),
    tag.toString("base64"),
    encrypted.toString("base64")
  ].join(".");
}

function decrypt(payload) {
  if (typeof payload !== "string") {
    throw new Error("Invalid encrypted WhatsApp auth record.");
  }

  const parts = payload.split(".");

  if (parts.length !== 3 || parts.some(part => !part)) {
    throw new Error("Invalid encrypted WhatsApp auth record.");
  }

  const [ivPart, tagPart, dataPart] = parts;

  const iv = Buffer.from(ivPart, "base64");
  const tag = Buffer.from(tagPart, "base64");
  const encrypted = Buffer.from(dataPart, "base64");

  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Invalid WhatsApp auth encryption format.");
  }

  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    getEncryptionKey(),
    iv
  );

  decipher.setAuthTag(tag);

  const plaintext = Buffer.concat([
    decipher.update(encrypted),
    decipher.final()
  ]);

  return JSON.parse(
    plaintext.toString("utf8"),
    BufferJSON.reviver
  );
}

export async function usePostgresAuthState(sessionInternalId) {
  if (!sessionInternalId) {
    throw new Error("A valid internal session ID is required.");
  }

  const storedCreds = await query(
    `SELECT encrypted_value
     FROM wa_auth_state
     WHERE session_id = $1
       AND key_type = 'creds'
       AND key_id = 'main'`,
    [sessionInternalId]
  );

  const creds = storedCreds.rows[0]
    ? decrypt(storedCreds.rows[0].encrypted_value)
    : initAuthCreds();

  const state = {
    creds,

    keys: {
      async get(type, ids) {
        if (!ids.length) return {};

        const result = await query(
          `SELECT key_id, encrypted_value
           FROM wa_auth_state
           WHERE session_id = $1
             AND key_type = $2
             AND key_id = ANY($3::text[])`,
          [sessionInternalId, type, ids]
        );

        const values = {};

        for (const row of result.rows) {
          let value = decrypt(row.encrypted_value);

          if (type === "app-state-sync-key") {
            value =
              proto.Message.AppStateSyncKeyData.fromObject(value);
          }

          values[row.key_id] = value;
        }

        return values;
      },

      async set(data) {
        for (const [type, entries] of Object.entries(data)) {
          for (const [id, value] of Object.entries(entries || {})) {
            if (value === null || value === undefined) {
              await query(
                `DELETE FROM wa_auth_state
                 WHERE session_id = $1
                   AND key_type = $2
                   AND key_id = $3`,
                [sessionInternalId, type, id]
              );

              continue;
            }

            await query(
              `INSERT INTO wa_auth_state (
                session_id,
                key_type,
                key_id,
                encrypted_value,
                updated_at
              )
              VALUES ($1, $2, $3, $4, NOW())
              ON CONFLICT (session_id, key_type, key_id)
              DO UPDATE SET
                encrypted_value = EXCLUDED.encrypted_value,
                updated_at = NOW()`,
              [
                sessionInternalId,
                type,
                id,
                encrypt(value)
              ]
            );
          }
        }
      }
    }
  };

  const saveCreds = async () => {
    await query(
      `INSERT INTO wa_auth_state (
        session_id,
        key_type,
        key_id,
        encrypted_value,
        updated_at
      )
      VALUES ($1, 'creds', 'main', $2, NOW())
      ON CONFLICT (session_id, key_type, key_id)
      DO UPDATE SET
        encrypted_value = EXCLUDED.encrypted_value,
        updated_at = NOW()`,
      [sessionInternalId, encrypt(creds)]
    );
  };

  return {
    state,
    saveCreds
  };
}
