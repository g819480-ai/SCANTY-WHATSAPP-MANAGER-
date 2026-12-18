
import express from "express";
import { query } from "../db-postgres.js";
import {
  authenticateSession
} from "../middleware/session-auth-postgres.js";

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

router.use("/:internalId", authenticateSession);

// List private chats and their latest captured messages.
router.get("/:internalId/chats", async (req, res) => {
  try {
    const result = await query(
      `SELECT
        m.chat_id,
        COUNT(*)::INTEGER AS message_count,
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
      WHERE m.session_id = $1
        AND (
          m.chat_id LIKE '%@s.whatsapp.net'
          OR m.chat_id LIKE '%@lid'
        )
      GROUP BY m.session_id, m.chat_id
      ORDER BY last_message_time DESC
      LIMIT 500`,
      [req.sessionInternalId]
    );

    res.json({
      success: true,
      chats: result.rows
    });
  } catch (error) {
    console.error("PostgreSQL chat list error:", error.message);

    res.status(500).json({
      success: false,
      error: "Could not load chats."
    });
  }
});

// Retrieve history for one private chat.
router.get(
  "/:internalId/history/:chatId",
  async (req, res) => {
    try {
      const chatId = req.params.chatId;

      if (!isPrivateChat(chatId)) {
        return res.status(400).json({
          success: false,
          error: "Only private chats are supported."
        });
      }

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
          AND chat_id = $2
          AND timestamp < $3
        ORDER BY timestamp DESC
        LIMIT $4`,
        [
          req.sessionInternalId,
          chatId,
          before,
          limit
        ]
      );

      res.json({
        success: true,
        messages: result.rows.reverse()
      });
    } catch (error) {
      console.error(
        "PostgreSQL message history error:",
        error.message
      );

      res.status(500).json({
        success: false,
        error: "Could not load message history."
      });
    }
  }
);

// Search captured messages belonging to this session.
router.get("/:internalId/search", async (req, res) => {
  try {
    const searchTerm = String(req.query.q || "").trim();

    if (
      searchTerm.length < 2 ||
      searchTerm.length > 200
    ) {
      return res.status(400).json({
        success: false,
        error: "Search must contain between 2 and 200 characters."
      });
    }

    const limit = Math.min(
      Math.max(
        Number.parseInt(req.query.limit, 10) || 50,
        1
      ),
      100
    );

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
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )
        AND body ILIKE $2
      ORDER BY timestamp DESC
      LIMIT $3`,
      [
        req.sessionInternalId,
        `%${searchTerm}%`,
        limit
      ]
    );

    res.json({
      success: true,
      messages: result.rows
    });
  } catch (error) {
    console.error(
      "PostgreSQL message search error:",
      error.message
    );

    res.status(500).json({
      success: false,
      error: "Message search failed."
    });
  }
});

export default router;
