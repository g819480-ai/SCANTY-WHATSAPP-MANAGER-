
import crypto from "node:crypto";
import { query } from "../db-postgres.js";

function isPrivateContact(id) {
  return Boolean(
    id &&
    (
      id.endsWith("@s.whatsapp.net") ||
      id.endsWith("@lid")
    )
  );
}

export async function saveWhatsAppContacts(
  sessionInternalId,
  contacts,
  io
) {
  if (!sessionInternalId) return;

  for (const contact of contacts || []) {
    const contactId = contact.id;

    if (!isPrivateContact(contactId)) continue;

    const name =
      contact.name ||
      contact.notify ||
      contact.verifiedName ||
      null;

    try {
      await query(
        `INSERT INTO contacts (
          id,
          session_id,
          contact_id,
          name,
          notify,
          verified_name,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (session_id, contact_id)
        DO UPDATE SET
          name = COALESCE(EXCLUDED.name, contacts.name),
          notify = COALESCE(EXCLUDED.notify, contacts.notify),
          verified_name = COALESCE(
            EXCLUDED.verified_name,
            contacts.verified_name
          ),
          updated_at = NOW()`,
        [
          crypto.randomUUID(),
          sessionInternalId,
          contactId,
          name,
          contact.notify || null,
          contact.verifiedName || null
        ]
      );

      io.to(`session:${sessionInternalId}`).emit(
        "contact:updated",
        {
          contactId,
          name
        }
      );
    } catch (error) {
      console.error("PostgreSQL contact save failed:", error.message);
    }
  }
}
