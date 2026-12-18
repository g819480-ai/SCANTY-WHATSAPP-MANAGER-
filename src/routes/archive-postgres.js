import express from "express";
import { query } from "../db-postgres.js";
import {
  authenticateSession
} from "../middleware/session-auth-postgres.js";

const router = express.Router();

router.use("/:internalId", authenticateSession);

// List deleted messages belonging only to this session.
router.get("/:internalId", async (req, res) => {
  try {
    const limit = Math.min(
      Math.max(
        Number.parseInt(req.query.limit, 10) || 50,
        1
      ),
      100
    );

    const before =
      Number(req.query.before) || Date.now() + 1;

    const result = await query(
      `SELECT
        id,
        chat_id,
        message_id,
        sender,
        body,
        direction,
        timestamp,
        is_deleted
      FROM messages
      WHERE session_id = $1
        AND is_deleted = TRUE
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )
        AND timestamp < $2
      ORDER BY timestamp DESC
      LIMIT $3`,
      [
        req.sessionInternalId,
        before,
        limit
      ]
    );

    res.json({
      success: true,
      messages: result.rows
    });
  } catch (error) {
    console.error(
      "PostgreSQL archive error:",
      error.message
    );

    res.status(500).json({
      success: false,
      error: "Could not load deleted messages."
    });
  }
});

// Count deleted messages belonging only to this session.
router.get("/:internalId/count", async (req, res) => {
  try {
    const result = await query(
      `SELECT COUNT(*)::INTEGER AS count
      FROM messages
      WHERE session_id = $1
        AND is_deleted = TRUE
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )`,
      [req.sessionInternalId]
    );

    res.json({
      success: true,
      count: result.rows[0].count
    });
  } catch (error) {
    console.error(
      "PostgreSQL archive count error:",
      error.message
    );

    res.status(500).json({
      success: false,
      error: "Could not count archived messages."
    });
  }
});

export default router;
