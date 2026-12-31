import { createHash } from 'node:crypto';

/**
 * Convert Meta webhook payloads into a small, validated message-event shape.
 * This function does not send replies or mutate storage.
 */
export function extractIncomingMessages(payload) {
  if (!payload || payload.object !== 'instagram' || !Array.isArray(payload.entry)) return [];
  const messages = [];
  for (const entry of payload.entry) {
    if (!entry || !Array.isArray(entry.messaging)) continue;
    for (const event of entry.messaging) {
      const message = event?.message;
      const senderId = event?.sender?.id;
      const recipientId = event?.recipient?.id;
      if (!message || message.is_echo === true || !senderId || !recipientId) continue;
      if (typeof message.text !== 'string' || !message.text.trim()) continue;
      const messageId = typeof message.mid === 'string' && message.mid ? message.mid : null;
      const timestamp = Number.isFinite(Number(event.timestamp)) ? Number(event.timestamp) : null;
      const fallbackIdentity = JSON.stringify({
        senderId: String(senderId),
        recipientId: String(recipientId),
        timestamp,
        text: message.text
      });
      const eventKey = messageId
        ? `instagram:message:${messageId}`
        : `instagram:message:sha256:${createHash('sha256').update(fallbackIdentity).digest('hex')}`;
      messages.push({
        eventKey,
        messageId,
        instagramAccountId: String(recipientId),
        senderId: String(senderId),
        text: message.text,
        timestamp
      });
    }
  }
  return messages;
}
