
import express from "express";
import rateLimit from "express-rate-limit";

import {
  createSession,
  verifyPendingSessionKey,
  getSessionByInternalId
} from "../whatsapp/session-store.js";

import {
  connectWhatsApp,
  disconnectWhatsApp
} from "../whatsapp/manager.js";

const router = express.Router();

const createLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false
});

function authenticatePending(req, res, next) {
  const internalId = req.params.internalId;
  const accessKey = req.get("x-session-key");

  if (!verifyPendingSessionKey(internalId, accessKey)) {
    return res.status(401).json({
      success: false,
      error: "Invalid session credentials."
    });
  }

  next();
}

router.post("/", createLimiter, async (req, res) => {
  try {
    const session = createSession();

    await connectWhatsApp(session.id, req.app.get("io"));

    res.status(201).json({
      success: true,
      message: "Connection started. Waiting for QR code.",
      internalId: session.id,
      accessKey: session.accessKey,
      status: "connecting"
    });
  } catch (error) {
    console.error("Session creation failed:", error.message);

    res.status(500).json({
      success: false,
      error: "Could not start WhatsApp connection."
    });
  }
});

router.get(
  "/pending/:internalId",
  authenticatePending,
  (req, res) => {
    const session = getSessionByInternalId(req.params.internalId);

    if (!session) {
      return res.status(404).json({
        success: false,
        error: "Session not found."
      });
    }

    // Return fields at the top level for the dashboard,
    // while retaining the nested session object for compatibility.
    res.json({
      success: true,
      status: session.status,
      sessionId: session.session_id,
      phoneNumber: session.phone_number,
      connectedAt: session.connected_at,
      session: {
        status: session.status,
        sessionId: session.session_id,
        phoneNumber: session.phone_number,
        connectedAt: session.connected_at
      }
    });
  }
);

router.post(
  "/pending/:internalId/disconnect",
  authenticatePending,
  async (req, res) => {
    try {
      const result = await disconnectWhatsApp(req.params.internalId);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error("Session disconnect failed:", error.message);

      res.status(500).json({
        success: false,
        error: "Could not disconnect session."
      });
    }
  }
);

export default router;
