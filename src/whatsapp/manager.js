
import {
  default as makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} from "@whiskeysockets/baileys";

import QRCode from "qrcode";
import pino from "pino";
import path from "node:path";
import fs from "node:fs/promises";

import {
  markSessionConnected,
  updateSessionStatus
} from "./session-store.js";

import {
  saveWhatsAppMessage,
  markMessageDeleted
} from "./messages.js";

import {
  saveWhatsAppContacts
} from "./contacts.js";

const logger = pino({ level: "silent" });
const sessions = new Map();

const sessionRoot = path.resolve(
  process.env.WA_SESSION_PATH || "./sessions"
);

await fs.mkdir(sessionRoot, {
  recursive: true,
  mode: 0o700
});

export function getSessionQr(sessionInternalId) {
  const session = sessions.get(sessionInternalId);

  return session?.qr || null;
}

function isRevocation(message) {
  const protocol = message?.message?.protocolMessage;

  return (
    protocol?.type === 0 ||
    protocol?.type === "REVOKE"
  );
}

function archiveRevocation(sessionId, message, io) {
  if (!isRevocation(message)) return;

  const originalKey = message.message.protocolMessage.key;

  if (!originalKey?.remoteJid || !originalKey?.id) return;

  markMessageDeleted(
    sessionId,
    originalKey.remoteJid,
    originalKey.id,
    io
  );
}

export function getConnectionStatus(sessionInternalId) {
  const session = sessions.get(sessionInternalId);

  return {
    status: session?.status || "disconnected",
    connected: session?.status === "connected"
  };
}

export async function connectWhatsApp(sessionInternalId, io) {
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

  const authDirectory = path.join(
    sessionRoot,
    sessionInternalId
  );

  await fs.mkdir(authDirectory, {
    recursive: true,
    mode: 0o700
  });

  const { state, saveCreds } =
    await useMultiFileAuthState(authDirectory);

  const session = {
    status: "connecting",
    socket: null,
    manualClose: false,
    reconnectTimer: null,
    qr: null
  };

  sessions.set(sessionInternalId, session);
  updateSessionStatus(sessionInternalId, "connecting");

  try {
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

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("messages.upsert", ({ messages }) => {
      for (const message of messages || []) {
        try {
          if (isRevocation(message)) {
            archiveRevocation(sessionInternalId, message, io);
          } else {
            saveWhatsAppMessage(sessionInternalId, message, io);
          }
        } catch (error) {
          console.error("Message processing failed:", error.message);
        }
      }
    });

    sock.ev.on("messages.update", updates => {
      for (const item of updates || []) {
        try {
          if (item.update?.message?.protocolMessage) {
            archiveRevocation(
              sessionInternalId,
              { message: item.update.message },
              io
            );
          }
        } catch (error) {
          console.error("Message update failed:", error.message);
        }
      }
    });

    sock.ev.on("messages.delete", event => {
      try {
        for (const key of event?.keys || []) {
          markMessageDeleted(
            sessionInternalId,
            key.remoteJid,
            key.id,
            io
          );
        }
      } catch (error) {
        console.error("Message deletion event failed:", error.message);
      }
    });

    sock.ev.on("contacts.upsert", contacts => {
      try {
        saveWhatsAppContacts(sessionInternalId, contacts, io);
      } catch (error) {
        console.error("Contact processing failed:", error.message);
      }
    });

    sock.ev.on("contacts.update", contacts => {
      try {
        saveWhatsAppContacts(sessionInternalId, contacts, io);
      } catch (error) {
        console.error("Contact processing failed:", error.message);
      }
    });

    sock.ev.on("connection.update", async update => {
      const { connection, lastDisconnect, qr } = update;

      if (sessions.get(sessionInternalId) !== session) return;

      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr);

          if (sessions.get(sessionInternalId) !== session) return;

          session.qr = qrDataUrl;

          io.to(`session:${sessionInternalId}`).emit("whatsapp:qr", {
            qr: qrDataUrl
          });
        } catch (error) {
          console.error("QR generation failed:", error.message);
        }
      }

      if (connection === "open") {
        try {
          session.status = "connected";
          session.qr = null;

          const phoneNumber = sock.user?.id
            ? sock.user.id.split(":")[0].split("@")[0]
            : null;

          const publicSessionId = markSessionConnected(
            sessionInternalId,
            phoneNumber
          );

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
          console.error("Session activation failed:", error.message);
          session.status = "error";
          updateSessionStatus(sessionInternalId, "error");
        }
      }

      if (connection === "close") {
        session.qr = null;

        const statusCode =
          lastDisconnect?.error?.output?.statusCode;

        const loggedOut =
          statusCode === DisconnectReason.loggedOut;

        session.status = loggedOut ? "logged_out" : "disconnected";

        updateSessionStatus(
          sessionInternalId,
          session.status
        );

        io.to(`session:${sessionInternalId}`).emit(
          "whatsapp:status",
          {
            status: session.status,
            loggedOut
          }
        );

        if (session.manualClose || loggedOut) {
          if (sessions.get(sessionInternalId) === session) {
            sessions.delete(sessionInternalId);
          }
          return;
        }

        if (sessions.get(sessionInternalId) === session) {
          sessions.delete(sessionInternalId);
        }

        session.reconnectTimer = setTimeout(() => {
          connectWhatsApp(sessionInternalId, io).catch(error => {
            console.error("Reconnect failed:", error.message);
          });
        }, 3000);
      }
    });

    return { status: "connecting" };
  } catch (error) {
    sessions.delete(sessionInternalId);
    updateSessionStatus(sessionInternalId, "error");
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

    try {
      session.socket?.end(undefined);
    } catch (error) {
      console.error("Socket shutdown error:", error.message);
    }

    sessions.delete(sessionInternalId);
  }

  updateSessionStatus(sessionInternalId, "disconnected");

  return { status: "disconnected" };
}

export async function logoutWhatsApp(sessionInternalId) {
  const session = sessions.get(sessionInternalId);

  if (session) {
    session.manualClose = true;

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
    }

    try {
      await session.socket?.logout();
    } catch (error) {
      console.error("WhatsApp logout error:", error.message);
    }

    sessions.delete(sessionInternalId);
  }

  await fs.rm(
    path.join(sessionRoot, sessionInternalId),
    { recursive: true, force: true }
  );

  updateSessionStatus(sessionInternalId, "logged_out");

  return { status: "logged_out" };
}
