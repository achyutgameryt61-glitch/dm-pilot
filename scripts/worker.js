import 'dotenv/config';
import {
  claimNextWebhookMessage,
  completeWebhookMessage,
  retryWebhookMessage,
  closePool
} from '../lib/account-store.js';
import { generateInstagramReply } from '../lib/ai-reply.js';
import { isWithinInstagramReplyWindow, sendInstagramTextMessage } from '../lib/instagram-send.js';

const pollMs = Math.max(1000, Number(process.env.WORKER_POLL_MS || 3000));
const maxAttempts = Math.max(1, Number(process.env.WORKER_MAX_ATTEMPTS || 5));
let stopping = false;
let busy = false;

async function processOne() {
  const item = await claimNextWebhookMessage();
  if (!item) return false;

  // Automation is explicitly opt-in per account; default false means no AI call and no send.
  if (!item.account.automationEnabled) {
    await completeWebhookMessage(item.id);
    return true;
  }

  try {
    if (!isWithinInstagramReplyWindow(item.timestamp)) {
      await completeWebhookMessage(item.id);
      return true;
    }
    const reply = await generateInstagramReply({
      incomingText: item.messageText,
      replyInstructions: item.account.replyInstructions
    });
    await sendInstagramTextMessage({
      instagramAccountId: item.account.instagramUserId,
      recipientId: item.senderId,
      accessToken: item.account.accessToken,
      text: reply
    });
    await completeWebhookMessage(item.id);
  } catch (error) {
    const result = await retryWebhookMessage(item.id, error, maxAttempts);
    console.error('DM worker item failed:', result?.status || 'unknown');
  }
  return true;
}

async function loop() {
  if (busy || stopping) return;
  busy = true;
  try {
    const worked = await processOne();
    if (!worked) await new Promise((resolve) => setTimeout(resolve, pollMs));
  } catch (error) {
    console.error('DM worker cycle failed:', error.message);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  } finally {
    busy = false;
    if (!stopping) setImmediate(loop);
  }
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  while (busy) await new Promise((resolve) => setTimeout(resolve, 50));
  await closePool();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
console.log('DM Pilot worker started. Per-account automation must be enabled to send replies.');
loop();
