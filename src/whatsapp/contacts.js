
import db from "../db.js";

function isPrivateContact(id) {
  return Boolean(
    id &&
    (
      id.endsWith("@s.whatsapp.net") ||
      id.endsWith("@lid")
    )
  );
}

export function saveWhatsAppContacts(userId, contacts, io) {
  for (const contact of contacts || []) {
    const contactId = contact.id;

    if (!isPrivateContact(contactId)) continue;

    const name =
      contact.name ||
      contact.notify ||
      contact.verifiedName ||
      null;

    try {
      db.prepare(`
        INSERT INTO contacts (
          id,
          user_id,
          contact_id,
          name,
          notify,
          verified_name,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)

        ON CONFLICT(user_id, contact_id)
        DO UPDATE SET
          name = COALESCE(excluded.name, contacts.name),
          notify = COALESCE(excluded.notify, contacts.notify),
          verified_name = COALESCE(
            excluded.verified_name,
            contacts.verified_name
          ),
          updated_at = CURRENT_TIMESTAMP
      `).run(
        `${userId}:${contactId}`,
        userId,
        contactId,
        name,
        contact.notify || null,
        contact.verifiedName || null
      );

      io.to(`user:${userId}`).emit("contact:updated", {
        contactId,
        name
      });
    } catch (error) {
      console.error(
        "Contact save failed:",
        error.message
      );
    }
  }
}
