
import db from "../db.js";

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

export function saveWhatsAppMessage(userId, message, io) {
  const key = message?.key;
  const chatId = key?.remoteJid;
  const messageId = key?.id;

  if (!chatId || !messageId) return;

  if (
    chatId.endsWith("@g.us") ||
    chatId.endsWith("@broadcast") ||
    chatId === "status@broadcast"
  ) {
    return;
  }

  const body = getMessageText(message.message);
  if (!body) return;

  const sender = key.fromMe
    ? "me"
    : key.participant || key.remoteJid;

  const direction = key.fromMe
    ? "outgoing"
    : "incoming";

  const timestamp = Number(
    message.messageTimestamp || Math.floor(Date.now() / 1000)
  );

  const result = db.prepare(`
    INSERT OR IGNORE INTO messages
    (id, user_id, chat_id, message_id, sender, body, direction, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `${userId}:${messageId}`,
    userId,
    chatId,
    messageId,
    sender,
    body,
    direction,
    timestamp
  );

  if (result.changes > 0) {
    io.to(`user:${userId}`).emit("message:new", {
      chatId,
      messageId,
      sender,
      body,
      direction,
      timestamp,
      is_deleted: 0
    });
  }
}

export function markMessageDeleted(userId, chatId, messageId, io) {
  if (!chatId || !messageId) return;

  if (
    chatId.endsWith("@g.us") ||
    chatId.endsWith("@broadcast") ||
    chatId === "status@broadcast"
  ) {
    return;
  }

  const result = db.prepare(`
    UPDATE messages
    SET is_deleted = 1
    WHERE user_id = ?
      AND chat_id = ?
      AND message_id = ?
      AND is_deleted = 0
  `).run(userId, chatId, messageId);

  if (result.changes > 0) {
    io.to(`user:${userId}`).emit("message:deleted", {
      chatId,
      messageId,
      is_deleted: 1
    });
  }
}
