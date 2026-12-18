
import crypto from "node:crypto";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import pino from "pino";
import { query } from "../db-postgres.js";

const logger = pino({ level: "silent" });
const MAX_MEDIA_SIZE = 20 * 1024 * 1024;

function unwrapMessage(message) {
  let content = message?.message;

  while (content) {
    const nested =
      content.ephemeralMessage?.message ||
      content.viewOnceMessage?.message ||
      content.viewOnceMessageV2?.message;

    if (!nested) break;
    content = nested;
  }

  return content || {};
}

function getMediaInfo(content) {
  const types = [
    ["imageMessage", "image"],
    ["videoMessage", "video"],
    ["audioMessage", "audio"],
    ["documentMessage", "document"],
    ["stickerMessage", "sticker"]
  ];

  for (const [property, kind] of types) {
    if (content[property]) {
      return {
        kind,
        data: content[property]
      };
    }
  }

  return null;
}

function getMessageText(content) {
  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.title ||
    content.templateButtonReplyMessage?.selectedDisplayText;

  if (text) return text;

  const media = getMediaInfo(content);

  if (media) {
    const labels = {
      image: "[Image]",
      video: "[Video]",
      audio: "[Audio]",
      document: "[Document]",
      sticker: "[Sticker]"
    };

    return labels[media.kind];
  }

  if (content.contactMessage) return "[Contact]";
  if (content.locationMessage) return "[Location]";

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

  if (
    !sessionInternalId ||
    !messageId ||
    !isPrivateChat(chatId)
  ) {
    return;
  }

  const content = unwrapMessage(message);
  const body = getMessageText(content);

  if (!body) return;

  const sender = key.fromMe
    ? "me"
    : key.participant || key.remoteJid;

  const direction = key.fromMe
    ? "outgoing"
    : "incoming";

  const timestamp = Number(
    message.messageTimestamp ||
    Math.floor(Date.now() / 1000)
  );

  let mediaData = null;
  let mediaMimeType = null;
  let mediaKind = null;
  let mediaFileName = null;

  const media = getMediaInfo(content);

  if (media) {
    mediaKind = media.kind;
    mediaMimeType =
      media.data.mimetype ||
      (
        media.kind === "image" ? "image/jpeg" :
        media.kind === "video" ? "video/mp4" :
        media.kind === "audio" ? "audio/ogg" :
        media.kind === "sticker" ? "image/webp" :
        "application/octet-stream"
      );

    if (media.kind === "document") {
      mediaFileName = media.data.fileName || "document";
    } else if (media.kind === "image") {
      mediaFileName = "image";
    } else if (media.kind === "video") {
      mediaFileName = "video";
    } else if (media.kind === "audio") {
      mediaFileName = "audio";
    } else if (media.kind === "sticker") {
      mediaFileName = "sticker.webp";
    }

    const declaredSize = Number(media.data.fileLength || 0);

    if (declaredSize > MAX_MEDIA_SIZE) {
      console.warn(
        `[Media] Skipped oversized ${media.kind} message ${messageId}`
      );
    } else {
      try {
        const downloaded = await downloadMediaMessage(
          message,
          "buffer",
          {},
          { logger }
        );

        if (downloaded?.length) {
          if (downloaded.length <= MAX_MEDIA_SIZE) {
            mediaData = Buffer.from(downloaded);
          } else {
            console.warn(
              `[Media] Skipped oversized downloaded file ${messageId}`
            );
          }
        }
      } catch (error) {
        console.error(
          `[Media] Could not download ${media.kind} ${messageId}:`,
          error.message
        );
      }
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
      media_data,
      media_kind,
      media_file_name
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT (session_id, chat_id, message_id)
    DO NOTHING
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
      mediaData,
      mediaKind,
      mediaFileName
    ]
  );

  if (result.rowCount > 0) {
    io.to(`session:${sessionInternalId}`).emit(
      "message:new",
      {
        chatId,
        messageId,
        sender,
        body,
        direction,
        timestamp,
        is_deleted: false,
        has_media: Boolean(mediaData),
        media_mime_type: mediaMimeType,
        media_kind: mediaKind,
        media_file_name: mediaFileName
      }
    );
  }
}

export async function markMessageDeleted(
  sessionInternalId,
  chatId,
  messageId,
  io
) {
  if (
    !sessionInternalId ||
    !messageId ||
    !isPrivateChat(chatId)
  ) {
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
    io.to(`session:${sessionInternalId}`).emit(
      "message:deleted",
      {
        chatId,
        messageId,
        is_deleted: true
      }
    );
  }
}
