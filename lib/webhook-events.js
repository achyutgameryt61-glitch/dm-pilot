import { createHash } from 'node:crypto';

const MAX_INCOMING_MESSAGE_LENGTH = 10_000;
const MAX_WEBHOOK_EVENTS = 500;

/**
 * Convert Meta webhook payloads into a small, validated message-event shape.
 * This function does not send replies or mutate storage.
 */
export function extractIncomingMessages(payload) {
  if (!payload || payload.object !== 'instagram' || !Array.isArray(payload.entry)) return [];
  const messages = [];
  let eventCount = 0;
  for (const entry of payload.entry) {
    if (!entry || !Array.isArray(entry.messaging)) continue;
    eventCount += entry.messaging.length;
    if (eventCount > MAX_WEBHOOK_EVENTS) {
      throw new Error('Webhook event batch exceeds the supported limit.');
    }
    for (const event of entry.messaging) {
      const message = event?.message;
      const senderId = event?.sender?.id;
      const recipientId = event?.recipient?.id;
      if (!message || message.is_echo === true || !senderId || !recipientId) continue;
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      const attachments = Array.isArray(message.attachments) ? message.attachments : [];
      if ((!text && attachments.length === 0) || text.length > MAX_INCOMING_MESSAGE_LENGTH) continue;
      const attachmentTypes = attachments
        .map((attachment) => typeof attachment?.type === 'string' ? attachment.type.slice(0, 40) : 'media')
        .slice(0, 5);
      const incomingText = text || (
        attachmentTypes.some((type) => /reel|video|share/i.test(type))
          ? 'The sender shared an Instagram reel or video without accompanying text. You cannot view the media itself. Do not guess what it contains; respond naturally and briefly, asking what they wanted to share or discuss.'
          : 'The sender shared an Instagram attachment without accompanying text. You cannot view the media itself. Do not guess what it contains; respond naturally and briefly.'
      );
      const messageId = typeof message.mid === 'string' && message.mid ? message.mid : null;
      const timestamp = Number.isFinite(Number(event.timestamp)) ? Number(event.timestamp) : null;
      const fallbackIdentity = JSON.stringify({
        senderId: String(senderId),
        recipientId: String(recipientId),
        timestamp,
        text: incomingText
      });
      const eventKey = messageId
        ? `instagram:message:${messageId}`
        : `instagram:message:sha256:${createHash('sha256').update(fallbackIdentity).digest('hex')}`;
      messages.push({
        eventKey,
        messageId,
        instagramAccountId: String(recipientId),
        senderId: String(senderId),
        text: incomingText,
        timestamp
      });
    }
  }
  return messages;
}
