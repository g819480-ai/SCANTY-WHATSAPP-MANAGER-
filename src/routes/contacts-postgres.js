import express from "express";
import { query } from "../db-postgres.js";
import {
  authenticateSession
} from "../middleware/session-auth-postgres.js";

const router = express.Router();

router.use("/:internalId", authenticateSession);

// List contacts belonging only to this session.
router.get("/:internalId", async (req, res) => {
  try {
    const result = await query(
      `SELECT
        contact_id,
        name,
        notify,
        verified_name,
        updated_at
      FROM contacts
      WHERE session_id = $1
        AND (
          contact_id LIKE '%@s.whatsapp.net'
          OR contact_id LIKE '%@lid'
        )
      ORDER BY LOWER(
        COALESCE(name, notify, verified_name, contact_id)
      )
      LIMIT 1000`,
      [req.sessionInternalId]
    );

    res.json({
      success: true,
      contacts: result.rows
    });
  } catch (error) {
    console.error(
      "PostgreSQL contact list error:",
      error.message
    );

    res.status(500).json({
      success: false,
      error: "Could not load contacts."
    });
  }
});

// Search contacts belonging only to this session.
router.get("/:internalId/search", async (req, res) => {
  try {
    const searchTerm = String(
      req.query.q || ""
    ).trim();

    if (
      searchTerm.length < 2 ||
      searchTerm.length > 200
    ) {
      return res.status(400).json({
        success: false,
        error: "Search must contain between 2 and 200 characters."
      });
    }

    const term = `%${searchTerm}%`;

    const result = await query(
      `SELECT
        contact_id,
        name,
        notify,
        verified_name,
        updated_at
      FROM contacts
      WHERE session_id = $1
        AND (
          contact_id LIKE '%@s.whatsapp.net'
          OR contact_id LIKE '%@lid'
        )
        AND (
          COALESCE(name, '') ILIKE $2
          OR COALESCE(notify, '') ILIKE $2
          OR COALESCE(verified_name, '') ILIKE $2
          OR contact_id ILIKE $2
        )
      ORDER BY LOWER(
        COALESCE(name, notify, verified_name, contact_id)
      )
      LIMIT 100`,
      [
        req.sessionInternalId,
        term
      ]
    );

    res.json({
      success: true,
      contacts: result.rows
    });
  } catch (error) {
    console.error(
      "PostgreSQL contact search error:",
      error.message
    );

    res.status(500).json({
      success: false,
      error: "Contact search failed."
    });
  }
});

export default router;
