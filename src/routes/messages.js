
import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import db from "../db.js";

const router = Router();

router.use(authenticate);

// List private conversations belonging to this user.
router.get("/chats", (req, res) => {
  const chats = db.prepare(`
    SELECT
      chat_id,
      MAX(timestamp) AS last_message_time,
      COUNT(*) AS message_count,
      SUM(CASE WHEN is_deleted = 1 THEN 1 ELSE 0 END) AS deleted_count
    FROM messages
    WHERE user_id = ?
      AND chat_id NOT LIKE '%@g.us'
      AND chat_id NOT LIKE '%@broadcast'
    GROUP BY chat_id
    ORDER BY last_message_time DESC
  `).all(req.user.id);

  res.json({ success: true, chats });
});

// Retrieve messages from one private conversation.
router.get("/history/:chatId", (req, res) => {
  const chatId = req.params.chatId;

  if (
    !chatId.endsWith("@s.whatsapp.net") &&
    !chatId.endsWith("@lid")
  ) {
    return res.status(400).json({
      error: "Invalid private chat"
    });
  }

  const limit = Math.min(
    Math.max(Number(req.query.limit) || 50, 1),
    100
  );

  const before = Number(req.query.before) || null;

  const messages = db.prepare(`
    SELECT
      message_id,
      chat_id,
      sender,
      body,
      direction,
      timestamp,
      is_deleted
    FROM messages
    WHERE user_id = ?
      AND chat_id = ?
      AND (? IS NULL OR timestamp < ?)
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(
    req.user.id,
    chatId,
    before,
    before,
    limit
  );

  res.json({
    success: true,
    messages: messages.reverse()
  });
});

// Search captured private messages.
router.get("/search", (req, res) => {
  const query = String(req.query.q || "").trim();

  if (query.length < 2 || query.length > 100) {
    return res.status(400).json({
      error: "Search must contain 2–100 characters"
    });
  }

  const results = db.prepare(`
    SELECT
      message_id,
      chat_id,
      sender,
      body,
      direction,
      timestamp,
      is_deleted
    FROM messages
    WHERE user_id = ?
      AND chat_id NOT LIKE '%@g.us'
      AND chat_id NOT LIKE '%@broadcast'
      AND body LIKE ?
    ORDER BY timestamp DESC
    LIMIT 100
  `).all(req.user.id, `%${query}%`);

  res.json({
    success: true,
    results
  });
});

export default router;
