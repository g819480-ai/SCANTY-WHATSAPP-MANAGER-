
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

// Create a pending session and start its WhatsApp QR connection.
router.post("/", createLimiter, async (req, res) => {
  let session;

  try {
    session = createSession();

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

// Check the status of a pending or connected session.
router.get(
  "/pending/:internalId",
  authenticatePending,
  (req, res) => {
    const session = getSessionByInternalId(
      req.params.internalId
    );

    if (!session) {
      return res.status(404).json({
        success: false,
        error: "Session not found."
      });
    }

    res.json({
      success: true,
      session: {
        status: session.status,
        sessionId: session.session_id,
        phoneNumber: session.phone_number,
        connectedAt: session.connected_at
      }
    });
  }
);

// Disconnect this session without deleting its saved authentication.
router.post(
  "/pending/:internalId/disconnect",
  authenticatePending,
  async (req, res) => {
    try {
      const result = await disconnectWhatsApp(
        req.params.internalId
      );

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
