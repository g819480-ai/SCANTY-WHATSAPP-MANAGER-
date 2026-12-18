
import express from "express";
import db from "../db.js";
import { authenticateSession } from "../middleware/session-auth.js";

const router = express.Router();

router.use("/:internalId", authenticateSession);

// List deleted messages for this session.
router.get("/:internalId", (req, res) => {
  try {
    const limit = Math.min(
      Math.max(Number.parseInt(req.query.limit, 10) || 50, 1),
      100
    );

    const before = Number(req.query.before) || Date.now() + 1;

    const messages = db.prepare(`
      SELECT
        id,
        chat_id,
        message_id,
        sender,
        body,
        direction,
        timestamp,
        is_deleted
      FROM messages
      WHERE session_id = ?
        AND is_deleted = 1
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )
        AND timestamp < ?
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(
      req.sessionInternalId,
      before,
      limit
    );

    res.json({
      success: true,
      messages
    });
  } catch (error) {
    console.error("Archive error:", error);

    res.status(500).json({
      success: false,
      error: "Could not load deleted messages."
    });
  }
});

// Count deleted messages in this session.
router.get("/:internalId/count", (req, res) => {
  try {
    const result = db.prepare(`
      SELECT COUNT(*) AS count
      FROM messages
      WHERE session_id = ?
        AND is_deleted = 1
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )
    `).get(req.sessionInternalId);

    res.json({
      success: true,
      count: result.count
    });
  } catch (error) {
    console.error("Archive count error:", error);

    res.status(500).json({
      success: false,
      error: "Could not count archived messages."
    });
  }
});

export default router;
