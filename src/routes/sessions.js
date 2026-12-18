
import express from "express";
import rateLimit from "express-rate-limit";

import {
  createSession,
  verifySessionKey,
  getSession
} from "../whatsapp/session-store.js";

const router = express.Router();

const createLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false
});

// Create a new independent session.
router.post("/", createLimiter, (req, res) => {
  try {
    const session = createSession();

    res.status(201).json({
      success: true,
      message: "Session created. Save your private access key.",
      sessionId: session.sessionId,
      accessKey: session.accessKey,
      status: "pending"
    });
  } catch (error) {
    console.error("Session creation error:", error);
    res.status(500).json({
      success: false,
      error: "Could not create session."
    });
  }
});

// Retrieve one session using its private access key.
router.get("/:sessionId", (req, res) => {
  try {
    const accessKey = req.get("x-session-key");

    if (!verifySessionKey(req.params.sessionId, accessKey)) {
      return res.status(401).json({
        success: false,
        error: "Invalid session credentials."
      });
    }

    const session = getSession(req.params.sessionId);

    if (!session) {
      return res.status(404).json({
        success: false,
        error: "Session not found."
      });
    }

    res.json({
      success: true,
      session
    });
  } catch (error) {
    console.error("Session lookup error:", error);
    res.status(500).json({
      success: false,
      error: "Could not retrieve session."
    });
  }
});

export default router;
