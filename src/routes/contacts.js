
import express from "express";
import db from "../db.js";
import { authenticateSession } from "../middleware/session-auth.js";

const router = express.Router();

router.use("/:internalId", authenticateSession);

// List contacts belonging to this WhatsApp session.
router.get("/:internalId", (req, res) => {
  try {
    const contacts = db.prepare(`
      SELECT
        contact_id,
        name,
        notify,
        verified_name,
        updated_at
      FROM contacts
      WHERE session_id = ?
        AND (
          contact_id LIKE '%@s.whatsapp.net'
          OR contact_id LIKE '%@lid'
        )
      ORDER BY
        COALESCE(name, notify, verified_name, contact_id) COLLATE NOCASE
      LIMIT 1000
    `).all(req.sessionInternalId);

    res.json({
      success: true,
      contacts
    });
  } catch (error) {
    console.error("Contact list error:", error);

    res.status(500).json({
      success: false,
      error: "Could not load contacts."
    });
  }
});

// Search contacts belonging only to this session.
router.get("/:internalId/search", (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (query.length < 2 || query.length > 200) {
      return res.status(400).json({
        success: false,
        error: "Search must contain between 2 and 200 characters."
      });
    }

    const term = `%${query}%`;

    const contacts = db.prepare(`
      SELECT
        contact_id,
        name,
        notify,
        verified_name,
        updated_at
      FROM contacts
      WHERE session_id = ?
        AND (
          contact_id LIKE '%@s.whatsapp.net'
          OR contact_id LIKE '%@lid'
        )
        AND (
          COALESCE(name, '') LIKE ?
          OR COALESCE(notify, '') LIKE ?
          OR COALESCE(verified_name, '') LIKE ?
          OR contact_id LIKE ?
        )
      ORDER BY
        COALESCE(name, notify, verified_name, contact_id) COLLATE NOCASE
      LIMIT 100
    `).all(
      req.sessionInternalId,
      term,
      term,
      term,
      term
    );

    res.json({
      success: true,
      contacts
    });
  } catch (error) {
    console.error("Contact search error:", error);

    res.status(500).json({
      success: false,
      error: "Contact search failed."
    });
  }
});

export default router;
