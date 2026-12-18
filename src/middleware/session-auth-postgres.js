
import {
  verifyPendingSessionKey
} from "../whatsapp/session-store-postgres.js";

export async function authenticateSession(req, res, next) {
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

    req.sessionInternalId = internalId;
    next();
  } catch (error) {
    console.error(
      "PostgreSQL session authentication failed:",
      error.message
    );

    res.status(503).json({
      success: false,
      error: "Session authentication is temporarily unavailable."
    });
  }
}
