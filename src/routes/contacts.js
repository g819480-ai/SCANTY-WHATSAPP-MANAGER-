
import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import db from "../db.js";

const router = Router();

router.use(authenticate);

router.get("/", (req, res) => {
  const contacts = db.prepare(`
    SELECT
      contact_id,
      name,
      notify,
      verified_name,
      updated_at
    FROM contacts
    WHERE user_id = ?
    ORDER BY
      COALESCE(name, notify, verified_name, contact_id)
      COLLATE NOCASE ASC
  `).all(req.user.id);

  res.json({
    success: true,
    contacts
  });
});

router.get("/search", (req, res) => {
  const query = String(req.query.q || "").trim();

  if (query.length < 2 || query.length > 100) {
    return res.status(400).json({
      error: "Search must contain 2–100 characters"
    });
  }

  const pattern = `%${query}%`;

  const contacts = db.prepare(`
    SELECT
      contact_id,
      name,
      notify,
      verified_name
    FROM contacts
    WHERE user_id = ?
      AND (
        name LIKE ?
        OR notify LIKE ?
        OR verified_name LIKE ?
        OR contact_id LIKE ?
      )
    ORDER BY name COLLATE NOCASE ASC
    LIMIT 100
  `).all(
    req.user.id,
    pattern,
    pattern,
    pattern,
    pattern
  );

  res.json({
    success: true,
    contacts
  });
});

export default router;
