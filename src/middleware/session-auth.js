
import { verifyPendingSessionKey } from "../whatsapp/session-store.js";

export function authenticateSession(req, res, next) {
  const internalId = req.params.internalId;
  const accessKey = req.get("x-session-key");

  if (!internalId || !accessKey) {
    return res.status(401).json({
      success: false,
      error: "Session credentials are required."
    });
  }

  if (!verifyPendingSessionKey(internalId, accessKey)) {
    return res.status(401).json({
      success: false,
      error: "Invalid session credentials."
    });
  }

  req.sessionInternalId = internalId;
  next();
}
