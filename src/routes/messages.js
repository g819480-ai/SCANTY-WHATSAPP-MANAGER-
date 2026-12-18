
import express from "express";
import db from "../db.js";
import { authenticateSession } from "../middleware/session-auth.js";

const router = express.Router();

function isPrivateChat(chatId) {
  return (
    typeof chatId === "string" &&
    (
      chatId.endsWith("@s.whatsapp.net") ||
      chatId.endsWith("@lid")
    )
  );
}

// Every endpoint requires the private credentials
// belonging to the requested WhatsApp session.
router.use("/:internalId", authenticateSession);

// List private chats with their latest captured message.
router.get("/:internalId/chats", (req, res) => {
  try {
    const chats = db.prepare(`
      SELECT
        m.chat_id,
        COUNT(*) AS message_count,
        MAX(m.timestamp) AS last_message_time,
        (
          SELECT latest.body
          FROM messages AS latest
          WHERE latest.session_id = m.session_id
            AND latest.chat_id = m.chat_id
          ORDER BY latest.timestamp DESC
          LIMIT 1
        ) AS last_message,
        (
          SELECT latest.direction
          FROM messages AS latest
          WHERE latest.session_id = m.session_id
            AND latest.chat_id = m.chat_id
          ORDER BY latest.timestamp DESC
          LIMIT 1
        ) AS last_message_direction
      FROM messages AS m
      WHERE m.session_id = ?
        AND (
          m.chat_id LIKE '%@s.whatsapp.net'
          OR m.chat_id LIKE '%@lid'
        )
      GROUP BY m.session_id, m.chat_id
      ORDER BY last_message_time DESC
      LIMIT 500
    `).all(req.sessionInternalId);

    res.json({
      success: true,
      chats
    });
  } catch (error) {
    console.error("Chat list error:", error);

    res.status(500).json({
      success: false,
      error: "Could not load chats."
    });
  }
});

// Retrieve message history for one private chat.
router.get("/:internalId/history/:chatId", (req, res) => {
  try {
    const chatId = req.params.chatId;

    if (!isPrivateChat(chatId)) {
      return res.status(400).json({
        success: false,
        error: "Only private chats are supported."
      });
    }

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
        AND chat_id = ?
        AND timestamp < ?
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(
      req.sessionInternalId,
      chatId,
      before,
      limit
    );

    res.json({
      success: true,
      messages: messages.reverse()
    });
  } catch (error) {
    console.error("Message history error:", error);

    res.status(500).json({
      success: false,
      error: "Could not load message history."
    });
  }
});

// Search captured messages within this session only.
router.get("/:internalId/search", (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (query.length < 2 || query.length > 200) {
      return res.status(400).json({
        success: false,
        error: "Search must contain between 2 and 200 characters."
      });
    }

    const limit = Math.min(
      Math.max(Number.parseInt(req.query.limit, 10) || 50, 1),
      100
    );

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
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )
        AND body LIKE ?
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(
      req.sessionInternalId,
      `%${query}%`,
      limit
    );

    res.json({
      success: true,
      messages
    });
  } catch (error) {
    console.error("Message search error:", error);

    res.status(500).json({
      success: false,
      error: "Message search failed."
    });
  }
});

export default router;
