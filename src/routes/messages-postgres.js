
import express from "express";
import { query } from "../db-postgres.js";
import { authenticateSession } from "../middleware/session-auth-postgres.js";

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

// List private chats.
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

    res.json({ success: true, chats: result.rows });
  } catch (error) {
    console.error("Chat list error:", error.message);
    res.status(500).json({
      success: false,
      error: "Could not load chats."
    });
  }
});

// Media gallery listing. Never returns the binary media data.
router.get("/:internalId/media-gallery", async (req, res) => {
  try {
    const allowedKinds = [
      "image",
      "video",
      "audio",
      "document",
      "sticker"
    ];

    const requestedKind = String(req.query.kind || "").trim();
    const kind = allowedKinds.includes(requestedKind)
      ? requestedKind
      : null;

    const chatId = req.query.chatId
      ? String(req.query.chatId)
      : null;

    if (chatId && !isPrivateChat(chatId)) {
      return res.status(400).json({
        success: false,
        error: "Invalid conversation."
      });
    }

    const search = String(req.query.q || "").trim().slice(0, 150);

    const limit = Math.min(
      Math.max(Number.parseInt(req.query.limit, 10) || 50, 1),
      100
    );

    const offset = Math.max(
      Number.parseInt(req.query.offset, 10) || 0,
      0
    );

    const result = await query(
      `SELECT
        message_id,
        chat_id,
        sender,
        body,
        direction,
        timestamp,
        is_deleted,
        media_mime_type,
        COALESCE(
          media_kind,
          CASE
            WHEN media_mime_type LIKE 'image/%' THEN 'image'
            WHEN media_mime_type LIKE 'video/%' THEN 'video'
            WHEN media_mime_type LIKE 'audio/%' THEN 'audio'
            ELSE 'document'
          END
        ) AS media_kind,
        media_file_name
      FROM messages
      WHERE session_id = $1
        AND media_data IS NOT NULL
        AND (
          chat_id LIKE '%@s.whatsapp.net'
          OR chat_id LIKE '%@lid'
        )
        AND (
          $2::TEXT IS NULL
          OR COALESCE(
            media_kind,
            CASE
              WHEN media_mime_type LIKE 'image/%' THEN 'image'
              WHEN media_mime_type LIKE 'video/%' THEN 'video'
              WHEN media_mime_type LIKE 'audio/%' THEN 'audio'
              ELSE 'document'
            END
          ) = $2
        )
        AND ($3::TEXT IS NULL OR chat_id = $3)
        AND (
          $4 = ''
          OR body ILIKE '%' || $4 || '%'
          OR COALESCE(media_file_name, '') ILIKE '%' || $4 || '%'
        )
      ORDER BY timestamp DESC
      LIMIT $5 OFFSET $6`,
      [
        req.sessionInternalId,
        kind,
        chatId,
        search,
        limit,
        offset
      ]
    );

    res.json({
      success: true,
      media: result.rows,
      count: result.rowCount,
      limit,
      offset
    });
  } catch (error) {
    console.error("Media gallery error:", error.message);
    res.status(500).json({
      success: false,
      error: "Could not load media gallery."
    });
  }
});

// Retrieve message history.
router.get("/:internalId/history/:chatId", async (req, res) => {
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
        media_kind,
        media_file_name,
        (media_data IS NOT NULL) AS has_media
      FROM messages
      WHERE session_id = $1
        AND chat_id = $2
        AND timestamp < $3
      ORDER BY timestamp DESC
      LIMIT $4`,
      [req.sessionInternalId, chatId, before, limit]
    );

    res.json({
      success: true,
      messages: result.rows.reverse()
    });
  } catch (error) {
    console.error("Message history error:", error.message);
    res.status(500).json({
      success: false,
      error: "Could not load message history."
    });
  }
});

// Stream saved media to the authenticated session owner.
router.get("/:internalId/media/:messageId", async (req, res) => {
  try {
    const messageId = req.params.messageId;
    const chatId = req.query.chatId;

    if (!messageId || !isPrivateChat(chatId)) {
      return res.status(400).json({
        success: false,
        error: "Invalid media request."
      });
    }

    const result = await query(
      `SELECT
        media_data,
        media_mime_type,
        media_file_name
      FROM messages
      WHERE session_id = $1
        AND chat_id = $2
        AND message_id = $3
        AND media_data IS NOT NULL
      LIMIT 1`,
      [req.sessionInternalId, chatId, messageId]
    );

    if (!result.rowCount) {
      return res.status(404).json({
        success: false,
        error: "Media not found."
      });
    }

    const media = result.rows[0];
    const buffer = media.media_data;
    const mimeType = media.media_mime_type || "application/octet-stream";

    const safeName = String(media.media_file_name || "whatsapp-media")
      .replace(/[\r\n"\\]/g, "_")
      .slice(0, 120);

    let start = 0;
    let end = buffer.length - 1;

    res.set({
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `inline; filename="${safeName}"`
    });

    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);

      if (!match) {
        res.set("Content-Range", `bytes */${buffer.length}`);
        return res.status(416).end();
      }

      if (match[1]) start = Number(match[1]);
      if (match[2]) end = Number(match[2]);

      if (!match[1] && match[2]) {
        const suffixLength = Number(match[2]);
        start = Math.max(0, buffer.length - suffixLength);
        end = buffer.length - 1;
      }

      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        start >= buffer.length
      ) {
        res.set("Content-Range", `bytes */${buffer.length}`);
        return res.status(416).end();
      }

      end = Math.min(end, buffer.length - 1);

      res.status(206);
      res.set({
        "Content-Range": `bytes ${start}-${end}/${buffer.length}`,
        "Content-Length": String(end - start + 1)
      });

      return res.send(buffer.subarray(start, end + 1));
    }

    res.set("Content-Length", String(buffer.length));
    return res.send(buffer);
  } catch (error) {
    console.error("Media streaming error:", error.message);
    res.status(500).json({
      success: false,
      error: "Could not retrieve media."
    });
  }
});

// Search captured messages.
router.get("/:internalId/search", async (req, res) => {
  try {
    const searchTerm = String(req.query.q || "").trim();

    if (searchTerm.length < 2 || searchTerm.length > 200) {
      return res.status(400).json({
        success: false,
        error: "Search must contain between 2 and 200 characters."
      });
    }

    const limit = Math.min(
      Math.max(Number.parseInt(req.query.limit, 10) || 50, 1),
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
        media_kind,
        media_file_name,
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
      [req.sessionInternalId, `%${searchTerm}%`, limit]
    );

    res.json({
      success: true,
      messages: result.rows
    });
  } catch (error) {
    console.error("Message search error:", error.message);
    res.status(500).json({
      success: false,
      error: "Message search failed."
    });
  }
});

export default router;
