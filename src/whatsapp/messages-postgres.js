
import {
  default as makeWASocket,
  DisconnectReason
} from "@whiskeysockets/baileys";

import QRCode from "qrcode";
import pino from "pino";

import { usePostgresAuthState } from "./auth-state-postgres.js";

import {
  markSessionConnected,
  updateSessionStatus
} from "./session-store-postgres.js";

import {
  saveWhatsAppMessage,
  markMessageDeleted
} from "./messages-postgres.js";

import {
  saveWhatsAppContacts
} from "./contacts-postgres.js";

import { query } from "../db-postgres.js";

const logger = pino({ level: "silent" });
const sessions = new Map();

let shuttingDown = false;

function logError(label, error) {
  console.error(label, error?.message || error);
}

function isRevocation(message) {
  const protocol = message?.message?.protocolMessage;

  return (
    protocol?.type === 0 ||
    protocol?.type === "REVOKE"
  );
}

async function archiveRevocation(sessionId, message, io) {
  if (!isRevocation(message)) return;

  const originalKey = message.message.protocolMessage.key;

  if (!originalKey?.remoteJid || !originalKey?.id) return;

  await markMessageDeleted(
    sessionId,
    originalKey.remoteJid,
    originalKey.id,
    io
  );
}

export function getSessionQr(sessionInternalId) {
  return sessions.get(sessionInternalId)?.qr || null;
}

export function getConnectionStatus(sessionInternalId) {
  const session = sessions.get(sessionInternalId);

  return {
    status: session?.status || "disconnected",
    connected: session?.status === "connected"
  };
}

export async function connectWhatsApp(sessionInternalId, io) {
  if (shuttingDown) {
    throw new Error("Server is shutting down.");
  }

  if (!sessionInternalId) {
    throw new Error("A valid internal session ID is required.");
  }

  const existing = sessions.get(sessionInternalId);

  if (
    existing?.status === "connected" ||
    existing?.status === "connecting"
  ) {
    return getConnectionStatus(sessionInternalId);
  }

  const session = {
    status: "connecting",
    socket: null,
    manualClose: false,
    reconnectTimer: null,
    qr: null
  };

  sessions.set(sessionInternalId, session);

  try {
    await updateSessionStatus(sessionInternalId, "connecting");

    const { state, saveCreds } =
      await usePostgresAuthState(sessionInternalId);

    if (shuttingDown || sessions.get(sessionInternalId) !== session) {
      return { status: "stopping" };
    }

    const sock = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      browser: [
        "SCANTY WHATSAPP MANAGER",
        "Chrome",
        "1.0.0"
      ]
    });

    session.socket = sock;

    sock.ev.on("creds.update", () => {
      saveCreds().catch(error => {
        logError("WhatsApp credential save failed:", error);
      });
    });

    sock.ev.on("messages.upsert", ({ messages }) => {
      for (const message of messages || []) {
        const task = isRevocation(message)
          ? archiveRevocation(sessionInternalId, message, io)
          : saveWhatsAppMessage(sessionInternalId, message, io);

        task.catch(error => {
          logError("Message processing failed:", error);
        });
      }
    });

    sock.ev.on("messages.update", updates => {
      for (const item of updates || []) {
        if (!item.update?.message?.protocolMessage) continue;

        archiveRevocation(
          sessionInternalId,
          { message: item.update.message },
          io
        ).catch(error => {
          logError("Message update failed:", error);
        });
      }
    });

    sock.ev.on("messages.delete", event => {
      for (const key of event?.keys || []) {
        markMessageDeleted(
          sessionInternalId,
          key.remoteJid,
          key.id,
          io
        ).catch(error => {
          logError("Message deletion save failed:", error);
        });
      }
    });

    sock.ev.on("contacts.upsert", contacts => {
      saveWhatsAppContacts(
        sessionInternalId,
        contacts,
        io
      ).catch(error => {
        logError("Contact processing failed:", error);
      });
    });

    sock.ev.on("contacts.update", contacts => {
      saveWhatsAppContacts(
        sessionInternalId,
        contacts,
        io
      ).catch(error => {
        logError("Contact processing failed:", error);
      });
    });

    sock.ev.on("connection.update", async update => {
      if (sessions.get(sessionInternalId) !== session) return;

      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr);

          if (
            shuttingDown ||
            sessions.get(sessionInternalId) !== session
          ) {
            return;
          }

          session.qr = qrDataUrl;

          io.to(`session:${sessionInternalId}`).emit(
            "whatsapp:qr",
            { qr: qrDataUrl }
          );
        } catch (error) {
          logError("QR generation failed:", error);
        }
      }

      if (connection === "open") {
        try {
          const phoneNumber = sock.user?.id
            ? sock.user.id.split(":")[0].split("@")[0]
            : null;

          const publicSessionId = await markSessionConnected(
            sessionInternalId,
            phoneNumber
          );

          if (
            shuttingDown ||
            sessions.get(sessionInternalId) !== session
          ) {
            return;
          }

          session.status = "connected";
          session.qr = null;

          io.to(`session:${sessionInternalId}`).emit(
            "session:connected",
            {
              sessionId: publicSessionId,
              phoneNumber,
              status: "connected"
            }
          );

          io.to(`session:${sessionInternalId}`).emit(
            "whatsapp:status",
            { status: "connected" }
          );
        } catch (error) {
          logError("Session activation failed:", error);

          session.status = "error";

          await updateSessionStatus(
            sessionInternalId,
            "error"
          ).catch(err => logError("Status update failed:", err));
        }
      }

      if (connection === "close") {
        session.qr = null;

        // A server shutdown must preserve the saved DB status.
        if (shuttingDown || session.manualClose) {
          if (sessions.get(sessionInternalId) === session) {
            sessions.delete(sessionInternalId);
          }
          return;
        }

        const statusCode =
          lastDisconnect?.error?.output?.statusCode;

        const loggedOut =
          statusCode === DisconnectReason.loggedOut;

        session.status = loggedOut
          ? "logged_out"
          : "disconnected";

        await updateSessionStatus(
          sessionInternalId,
          session.status
        ).catch(error => {
          logError("Connection status update failed:", error);
        });

        io.to(`session:${sessionInternalId}`).emit(
          "whatsapp:status",
          {
            status: session.status,
            loggedOut
          }
        );

        if (loggedOut) {
          sessions.delete(sessionInternalId);
          return;
        }

        sessions.delete(sessionInternalId);

        session.reconnectTimer = setTimeout(() => {
          if (shuttingDown) return;

          connectWhatsApp(sessionInternalId, io).catch(error => {
            logError("WhatsApp reconnect failed:", error);
          });
        }, 3000);
      }
    });

    return { status: "connecting" };
  } catch (error) {
    if (sessions.get(sessionInternalId) === session) {
      sessions.delete(sessionInternalId);
    }

    if (!shuttingDown) {
      await updateSessionStatus(
        sessionInternalId,
        "error"
      ).catch(err => logError("Session error status failed:", err));
    }

    throw error;
  }
}

export async function disconnectWhatsApp(sessionInternalId) {
  const session = sessions.get(sessionInternalId);

  if (session) {
    session.manualClose = true;

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
    }

    sessions.delete(sessionInternalId);

    try {
      session.socket?.end(undefined);
    } catch (error) {
      logError("Socket shutdown failed:", error);
    }
  }

  await updateSessionStatus(
    sessionInternalId,
    "disconnected"
  );

  return { status: "disconnected" };
}

export async function logoutWhatsApp(sessionInternalId) {
  const session = sessions.get(sessionInternalId);

  if (session) {
    session.manualClose = true;

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
    }

    sessions.delete(sessionInternalId);

    try {
      await session.socket?.logout();
    } catch (error) {
      logError("WhatsApp logout failed:", error);
    }
  }

  await query(
    `DELETE FROM wa_auth_state
     WHERE session_id = $1`,
    [sessionInternalId]
  );

  await updateSessionStatus(
    sessionInternalId,
    "logged_out"
  );

  return { status: "logged_out" };
}

export async function stopAllWhatsApp() {
  shuttingDown = true;

  const activeSessions = [...sessions.entries()];

  for (const [sessionInternalId, session] of activeSessions) {
    session.manualClose = true;

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }

    // Remove first so late socket events cannot change saved DB status.
    sessions.delete(sessionInternalId);

    try {
      session.socket?.end(undefined);
    } catch (error) {
      logError(
        `Could not stop WhatsApp session ${sessionInternalId}:`,
        error
      );
    }
  }

  console.log(
    `Stopped ${activeSessions.length} WhatsApp socket(s) for server shutdown.`
  );
}
