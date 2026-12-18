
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
  console.error(label, error?.stack || error?.message || error);
}

function logConnection(sessionId, update) {
  console.log(`[WA ${sessionId}] Connection update:`, {
    connection: update.connection || "pending",
    qrReceived: Boolean(update.qr),
    disconnectCode:
      update.lastDisconnect?.error?.output?.statusCode || null,
    disconnectReason:
      update.lastDisconnect?.error?.message || null
  });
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

async function processMessages(sessionId, messages, io) {
  for (const message of messages || []) {
    try {
      if (isRevocation(message)) {
        await archiveRevocation(sessionId, message, io);
      } else {
        await saveWhatsAppMessage(sessionId, message, io);
      }
    } catch (error) {
      logError(
        `[WA ${sessionId}] Message processing failed:`,
        error
      );
    }
  }
}

async function saveContactsFromMessages(sessionId, messages, io, sock) {
  const contacts = [];

  for (const message of messages || []) {
    const key = message?.key;
    if (!key) continue;

    // For incoming messages, the remote JID identifies the sender.
    // For outgoing messages, use the recipient JID.
    const contactId = key.remoteJid;

    if (
      !contactId ||
      (
        !contactId.endsWith("@s.whatsapp.net") &&
        !contactId.endsWith("@lid")
      )
    ) {
      continue;
    }

    const name = key.fromMe
      ? null
      : message.pushName || null;

    if (name) {
      contacts.push({
        id: contactId,
        name,
        notify: name
      });
    }
  }

  if (contacts.length) {
    await saveWhatsAppContacts(sessionId, contacts, io);
  }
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

  console.log(`[WA ${sessionInternalId}] Starting WhatsApp connection.`);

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
      syncFullHistory: true,
      browser: ["Mac OS", "Chrome", "1.0.0"],
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 25000
    });

    session.socket = sock;

    sock.ev.on("creds.update", () => {
      saveCreds().catch(error => {
        logError(
          `[WA ${sessionInternalId}] Credential save failed:`,
          error
        );
      });
    });

    // Capture all live incoming and outgoing message batches.
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      const batch = messages || [];

      console.log(`[WA ${sessionInternalId}] Message batch received:`, {
        type: type || "unknown",
        count: batch.length
      });

      try {
        await processMessages(sessionInternalId, batch, io);

        await saveContactsFromMessages(
          sessionInternalId,
          batch,
          io,
          sock
        );
      } catch (error) {
        logError(
          `[WA ${sessionInternalId}] Message batch processing failed:`,
          error
        );
      }
    });

    // Capture history if WhatsApp sends it to this connected device.
    sock.ev.on("messaging-history.set", async history => {
      if (sessions.get(sessionInternalId) !== session) return;

      console.log(`[WA ${sessionInternalId}] History received:`, {
        messages: history?.messages?.length || 0,
        chats: history?.chats?.length || 0,
        contacts: history?.contacts?.length || 0,
        isLatest: history?.isLatest || false
      });

      await processMessages(
        sessionInternalId,
        history?.messages || [],
        io
      );

      if (history?.contacts?.length) {
        await saveWhatsAppContacts(
          sessionInternalId,
          history.contacts,
          io
        );
      }

      io.to(`session:${sessionInternalId}`).emit(
        "history:sync",
        {
          messagesReceived: history?.messages?.length || 0,
          chatsReceived: history?.chats?.length || 0,
          isLatest: Boolean(history?.isLatest)
        }
      );
    });

    sock.ev.on("messages.update", updates => {
      for (const item of updates || []) {
        if (!item.update?.message?.protocolMessage) continue;

        archiveRevocation(
          sessionInternalId,
          { message: item.update.message },
          io
        ).catch(error => {
          logError(
            `[WA ${sessionInternalId}] Message update failed:`,
            error
          );
        });
      }
    });

    sock.ev.on("messages.delete", event => {
      for (const key of event?.keys || []) {
        if (!key.remoteJid || !key.id) continue;

        markMessageDeleted(
          sessionInternalId,
          key.remoteJid,
          key.id,
          io
        ).catch(error => {
          logError(
            `[WA ${sessionInternalId}] Message deletion save failed:`,
            error
          );
        });
      }
    });

    // Save newly received contacts.
    sock.ev.on("contacts.upsert", contacts => {
      console.log(`[WA ${sessionInternalId}] Contacts received:`, {
        count: contacts?.length || 0
      });

      saveWhatsAppContacts(
        sessionInternalId,
        contacts,
        io
      ).catch(error => {
        logError(
          `[WA ${sessionInternalId}] Contact processing failed:`,
          error
        );
      });
    });

    // Save contact name changes.
    sock.ev.on("contacts.update", contacts => {
      console.log(`[WA ${sessionInternalId}] Contact updates received:`, {
        count: contacts?.length || 0
      });

      saveWhatsAppContacts(
        sessionInternalId,
        contacts,
        io
      ).catch(error => {
        logError(
          `[WA ${sessionInternalId}] Contact update failed:`,
          error
        );
      });
    });

    sock.ev.on("connection.update", async update => {
      if (sessions.get(sessionInternalId) !== session) return;

      logConnection(sessionInternalId, update);

      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr);

          if (
            shuttingDown ||
            sessions.get(sessionInternalId) !== session
          ) return;

          session.qr = qrDataUrl;

          io.to(`session:${sessionInternalId}`).emit(
            "whatsapp:qr",
            { qr: qrDataUrl }
          );
        } catch (error) {
          logError(
            `[WA ${sessionInternalId}] QR generation failed:`,
            error
          );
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
          ) return;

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

          console.log(
            `[WA ${sessionInternalId}] WhatsApp connected successfully.`
          );
        } catch (error) {
          logError(
            `[WA ${sessionInternalId}] Session activation failed:`,
            error
          );

          session.status = "error";

          await updateSessionStatus(
            sessionInternalId,
            "error"
          ).catch(err => logError("Status update failed:", err));
        }
      }

      if (connection === "close") {
        session.qr = null;

        const statusCode =
          lastDisconnect?.error?.output?.statusCode;

        console.error(
          `[WA ${sessionInternalId}] Socket closed:`,
          lastDisconnect?.error?.message || "Unknown reason"
        );

        if (shuttingDown || session.manualClose) {
          if (sessions.get(sessionInternalId) === session) {
            sessions.delete(sessionInternalId);
          }
          return;
        }

        const loggedOut =
          statusCode === DisconnectReason.loggedOut;

        session.status = loggedOut
          ? "logged_out"
          : "disconnected";

        await updateSessionStatus(
          sessionInternalId,
          session.status
        ).catch(error => {
          logError(
            `[WA ${sessionInternalId}] Status update failed:`,
            error
          );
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
            logError(
              `[WA ${sessionInternalId}] Reconnect failed:`,
              error
            );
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
      ).catch(err => {
        logError(
          `[WA ${sessionInternalId}] Error status update failed:`,
          err
        );
      });
    }

    logError(
      `[WA ${sessionInternalId}] Connection startup failed:`,
      error
    );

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

  await updateSessionStatus(sessionInternalId, "disconnected");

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
    `DELETE FROM wa_auth_state WHERE session_id = $1`,
    [sessionInternalId]
  );

  await updateSessionStatus(sessionInternalId, "logged_out");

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
