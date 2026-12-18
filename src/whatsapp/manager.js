
import {
  default as makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} from "@whiskeysockets/baileys";

import QRCode from "qrcode";
import pino from "pino";
import path from "node:path";
import fs from "node:fs/promises";
import db from "../db.js";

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

function isRevocation(message) {
  const protocol = message?.message?.protocolMessage;

  return (
    protocol?.type === 0 ||
    protocol?.type === "REVOKE"
  );
}

function archiveRevocation(userId, message, io) {
  if (!isRevocation(message)) return;

  const originalKey =
    message.message.protocolMessage.key;

  if (!originalKey?.remoteJid || !originalKey?.id) return;

  markMessageDeleted(
    userId,
    originalKey.remoteJid,
    originalKey.id,
    io
  );
}

export function getConnectionStatus(userId) {
  const session = sessions.get(userId);

  return {
    status: session?.status || "disconnected",
    connected: session?.status === "connected"
  };
}

export async function connectWhatsApp(userId, io) {
  const existing = sessions.get(userId);

  if (
    existing?.status === "connected" ||
    existing?.status === "connecting"
  ) {
    return getConnectionStatus(userId);
  }

  const authDirectory = path.join(sessionRoot, userId);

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
    reconnectTimer: null
  };

  sessions.set(userId, session);

  db.prepare(`
    INSERT INTO whatsapp_sessions (id, user_id, status)
    VALUES (?, ?, 'connecting')
    ON CONFLICT(user_id)
    DO UPDATE SET status = 'connecting'
  `).run(userId, userId);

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

  // Save incoming and outgoing messages.
  sock.ev.on("messages.upsert", ({ messages }) => {
    for (const message of messages || []) {
      try {
        if (isRevocation(message)) {
          archiveRevocation(userId, message, io);
        } else {
          saveWhatsAppMessage(userId, message, io);
        }
      } catch (error) {
        console.error(
          "Message processing failed:",
          error.message
        );
      }
    }
  });

  // Handle message updates containing revocation data.
  sock.ev.on("messages.update", updates => {
    for (const item of updates || []) {
      try {
        if (item.update?.message?.protocolMessage) {
          archiveRevocation(
            userId,
            {
              message: item.update.message
            },
            io
          );
        }
      } catch (error) {
        console.error(
          "Message update failed:",
          error.message
        );
      }
    }
  });

  // Handle deletion events that provide message keys.
  sock.ev.on("messages.delete", event => {
    try {
      for (const key of event?.keys || []) {
        markMessageDeleted(
          userId,
          key.remoteJid,
          key.id,
          io
        );
      }
    } catch (error) {
      console.error(
        "Message deletion event failed:",
        error.message
      );
    }
  });

  // Save contacts received from WhatsApp.
  sock.ev.on("contacts.upsert", contacts => {
    saveWhatsAppContacts(userId, contacts, io);
  });

  sock.ev.on("contacts.update", contacts => {
    saveWhatsAppContacts(userId, contacts, io);
  });

  sock.ev.on("connection.update", async update => {
    const {
      connection,
      lastDisconnect,
      qr
    } = update;

    if (sessions.get(userId) !== session) return;

    if (qr) {
      try {
        const qrDataUrl = await QRCode.toDataURL(qr);

        io.to(`user:${userId}`).emit("whatsapp:qr", {
          qr: qrDataUrl
        });
      } catch (error) {
        console.error(
          "QR generation failed:",
          error.message
        );
      }
    }

    if (connection === "open") {
      session.status = "connected";

      db.prepare(`
        UPDATE whatsapp_sessions
        SET status = 'connected'
        WHERE user_id = ?
      `).run(userId);

      io.to(`user:${userId}`).emit("whatsapp:status", {
        status: "connected"
      });
    }

    if (connection === "close") {
      const statusCode =
        lastDisconnect?.error?.output?.statusCode;

      const loggedOut =
        statusCode === DisconnectReason.loggedOut;

      session.status = "disconnected";

      db.prepare(`
        UPDATE whatsapp_sessions
        SET status = 'disconnected'
        WHERE user_id = ?
      `).run(userId);

      io.to(`user:${userId}`).emit("whatsapp:status", {
        status: "disconnected",
        loggedOut
      });

      if (session.manualClose || loggedOut) {
        if (sessions.get(userId) === session) {
          sessions.delete(userId);
        }
        return;
      }

      if (sessions.get(userId) === session) {
        sessions.delete(userId);
      }

      session.reconnectTimer = setTimeout(() => {
        connectWhatsApp(userId, io).catch(error => {
          console.error(
            "Reconnect failed:",
            error.message
          );
        });
      }, 3000);
    }
  });

  return { status: "connecting" };
}

export async function disconnectWhatsApp(userId) {
  const session = sessions.get(userId);

  if (session) {
    session.manualClose = true;

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
    }

    if (session.socket) {
      session.socket.ev.removeAllListeners(
        "connection.update"
      );

      try {
        session.socket.end(undefined);
      } catch (error) {
        console.error(
          "Socket shutdown error:",
          error.message
        );
      }
    }
  }

  sessions.delete(userId);

  db.prepare(`
    UPDATE whatsapp_sessions
    SET status = 'disconnected'
    WHERE user_id = ?
  `).run(userId);

  return { status: "disconnected" };
}

export async function logoutWhatsApp(userId) {
  const session = sessions.get(userId);

  if (session) {
    session.manualClose = true;

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
    }

    if (session.socket) {
      session.socket.ev.removeAllListeners(
        "connection.update"
      );

      try {
        await session.socket.logout();
      } catch (error) {
        console.error(
          "WhatsApp logout error:",
          error.message
        );
      }
    }
  }

  sessions.delete(userId);

  await fs.rm(
    path.join(sessionRoot, userId),
    {
      recursive: true,
      force: true
    }
  );

  db.prepare(`
    UPDATE whatsapp_sessions
    SET status = 'disconnected'
    WHERE user_id = ?
  `).run(userId);

  return { status: "logged_out" };
}
