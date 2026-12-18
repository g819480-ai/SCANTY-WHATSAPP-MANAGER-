
import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import db from "../db.js";

const router = Router();

router.use(authenticate);

router.get("/", (req, res) => {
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
      AND is_deleted = 1
      AND (? IS NULL OR timestamp < ?)
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(
    req.user.id,
    before,
    before,
    limit
  );

  res.json({
    success: true,
    messages
  });
});

router.get("/count", (req, res) => {
  const result = db.prepare(`
    SELECT COUNT(*) AS count
    FROM messages
    WHERE user_id = ?
      AND is_deleted = 1
  `).get(req.user.id);

  res.json({
    success: true,
    count: result.count
  });
});

export default router;
