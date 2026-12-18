
import crypto from "node:crypto";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import pino from "pino";
import { query } from "../db-postgres.js";

const logger = pino({ level: "silent" });

function unwrapMessage(message) {
  let content = message?.message;

  while (content) {
    if (content.ephemeralMessage?.message) {
      content = content.ephemeralMessage.message;
      continue;
    }

    if (content.viewOnceMessage?.message) {
      content = content.viewOnceMessage.message;
      continue;
    }

    if (content.viewOnceMessageV2?.message) {
      content = content.viewOnceMessageV2.message;
      continue;
    }

    break;
  }

  return content || {};
}

function getMessageText(message) {
  if (!message) return "";

  const content =
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    message.buttonsResponseMessage?.selectedDisplayText ||
    message.listResponseMessage?.title ||
    message.templateButtonReplyMessage?.selectedDisplayText;

  if (content) return content;

  if (message.imageMessage) return "[Image]";
  if (message.videoMessage) return "[Video]";
  if (message.audioMessage) return "[Audio]";
  if (message.documentMessage) return "[Document]";
  if (message.stickerMessage) return "[Sticker]";
  if (message.contactMessage) return "[Contact]";
  if (message.locationMessage) return "[Location]";

  return "";
}

function isPrivateChat(chatId) {
  return Boolean(
    chatId &&
    (
      chatId.endsWith("@s.whatsapp.net") ||
      chatId.endsWith("@lid")
    )
  );
}

export async function saveWhatsAppMessage(
  sessionInternalId,
  message,
  io
) {
  const key = message?.key;
  const chatId = key?.remoteJid;
  const messageId = key?.id;

  if (!sessionInternalId || !messageId || !isPrivateChat(chatId)) {
    return;
  }

  const content = unwrapMessage(message);
  const body = getMessageText(content);

  if (!body) return;

  const sender = key.fromMe
    ? "me"
    : key.participant || key.remoteJid;

  const direction = key.fromMe ? "outgoing" : "incoming";

  const timestamp = Number(
    message.messageTimestamp || Math.floor(Date.now() / 1000)
  );

  let mediaData = null;
  let mediaMimeType = null;

  // Download and preserve actual incoming WhatsApp audio.
  if (content.audioMessage) {
    try {
      const audioBuffer = await downloadMediaMessage(
        message,
        "buffer",
        {},
        { logger }
      );

      if (audioBuffer && audioBuffer.length > 0) {
        mediaData = Buffer.from(audioBuffer);
        mediaMimeType =
          content.audioMessage.mimetype || "audio/ogg";
      }
    } catch (error) {
      console.error(
        `[Audio] Could not download audio for ${messageId}:`,
        error.message
      );
    }
  }

  const result = await query(
    `INSERT INTO messages (
      id,
      session_id,
      chat_id,
      message_id,
      sender,
      body,
      direction,
      timestamp,
      media_mime_type,
      media_data
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (session_id, chat_id, message_id) DO NOTHING
    RETURNING id`,
    [
      crypto.randomUUID(),
      sessionInternalId,
      chatId,
      messageId,
      sender,
      body,
      direction,
      timestamp,
      mediaMimeType,
      mediaData
    ]
  );

  if (result.rowCount > 0) {
    io.to(`session:${sessionInternalId}`).emit("message:new", {
      chatId,
      messageId,
      sender,
      body,
      direction,
      timestamp,
      is_deleted: false,
      has_media: Boolean(mediaData),
      media_mime_type: mediaMimeType
    });
  }
}

export async function markMessageDeleted(
  sessionInternalId,
  chatId,
  messageId,
  io
) {
  if (!sessionInternalId || !messageId || !isPrivateChat(chatId)) {
    return;
  }

  const result = await query(
    `UPDATE messages
     SET is_deleted = TRUE
     WHERE session_id = $1
       AND chat_id = $2
       AND message_id = $3
       AND is_deleted = FALSE
     RETURNING id`,
    [sessionInternalId, chatId, messageId]
  );

  if (result.rowCount > 0) {
    io.to(`session:${sessionInternalId}`).emit("message:deleted", {
      chatId,
      messageId,
      is_deleted: true
    });
  }
}
