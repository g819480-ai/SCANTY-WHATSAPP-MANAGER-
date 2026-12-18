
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

// Retrieve message history, including audio availability.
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
          is_deleted,
          media_mime_type,
          (media_data IS NOT NULL) AS has_media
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

// Stream audio only to the authenticated owner of this session.
router.get(
  "/:internalId/media/:messageId",
  async (req, res) => {
    try {
      const messageId = req.params.messageId;
      const chatId = req.query.chatId;

      if (
        typeof messageId !== "string" ||
        !messageId ||
        !isPrivateChat(chatId)
      ) {
        return res.status(400).json({
          success: false,
          error: "Invalid audio request."
        });
      }

      const result = await query(
        `SELECT media_data, media_mime_type
         FROM messages
         WHERE session_id = $1
           AND chat_id = $2
           AND message_id = $3
           AND media_data IS NOT NULL
         LIMIT 1`,
        [
          req.sessionInternalId,
          chatId,
          messageId
        ]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          error: "Audio not found."
        });
      }

      const audio = result.rows[0].media_data;
      const mimeType =
        result.rows[0].media_mime_type || "audio/ogg";

      const startHeader = req.headers.range;
      let start = 0;
      let end = audio.length - 1;

      res.set({
        "Content-Type": mimeType,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff"
      });

      if (startHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(startHeader);

        if (!match) {
          return res.status(416).end();
        }

        if (match[1]) {
          start = Number(match[1]);
        }

        if (match[2]) {
          end = Number(match[2]);
        }

        if (!match[1] && match[2]) {
          const suffixLength = Number(match[2]);
          start = Math.max(0, audio.length - suffixLength);
          end = audio.length - 1;
        }

        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          end < start ||
          start >= audio.length
        ) {
          return res.status(416).end();
        }

        end = Math.min(end, audio.length - 1);

        res.status(206);
        res.set({
          "Content-Range": `bytes ${start}-${end}/${audio.length}`,
          "Content-Length": String(end - start + 1)
        });

        return res.send(audio.subarray(start, end + 1));
      }

      res.set("Content-Length", String(audio.length));
      return res.send(audio);
    } catch (error) {
      console.error("Audio playback error:", error.message);

      res.status(500).json({
        success: false,
        error: "Could not play audio."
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
        is_deleted,
        media_mime_type,
        (media_data IS NOT NULL) AS has_media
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
