
import express from "express";
import rateLimit from "express-rate-limit";

import {
  createSession,
  verifyPendingSessionKey,
  getSessionByInternalId
} from "../whatsapp/session-store-postgres.js";

import {
  connectWhatsApp,
  disconnectWhatsApp
} from "../whatsapp/manager-postgres.js";

const router = express.Router();

const createLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false
});

async function authenticatePending(req, res, next) {
  try {
    const internalId = req.params.internalId;
    const accessKey = req.get("x-session-key");

    if (!internalId || !accessKey) {
      return res.status(401).json({
        success: false,
        error: "Session credentials are required."
      });
    }

    const valid = await verifyPendingSessionKey(
      internalId,
      accessKey
    );

    if (!valid) {
      return res.status(401).json({
        success: false,
        error: "Invalid session credentials."
      });
    }

    next();
  } catch (error) {
    console.error(
      "Pending session authentication failed:",
      error.message
    );

    res.status(503).json({
      success: false,
      error: "Session authentication is temporarily unavailable."
    });
  }
}

router.post("/", createLimiter, async (req, res) => {
  try {
    const session = await createSession();

    await connectWhatsApp(
      session.id,
      req.app.get("io")
    );

    res.status(201).json({
      success: true,
      message: "Connection started. Waiting for QR code.",
      internalId: session.id,
      accessKey: session.accessKey,
      status: "connecting"
    });
  } catch (error) {
    console.error(
      "PostgreSQL session creation failed:",
      error.message
    );

    res.status(500).json({
      success: false,
      error: "Could not start WhatsApp connection."
    });
  }
});

router.get(
  "/pending/:internalId",
  authenticatePending,
  async (req, res) => {
    try {
      const session = await getSessionByInternalId(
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
    } catch (error) {
      console.error(
        "Pending session lookup failed:",
        error.message
      );

      res.status(500).json({
        success: false,
        error: "Could not retrieve session."
      });
    }
  }
);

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
      console.error(
        "Session disconnect failed:",
        error.message
      );

      res.status(500).json({
        success: false,
        error: "Could not disconnect session."
      });
    }
  }
);

export default router;
