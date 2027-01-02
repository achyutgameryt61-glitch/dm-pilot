import 'dotenv/config';
import { readBoundedInteger, isRecoverySweepDue, isRetryableAiError } from '../lib/worker-config.js';
import {
  claimNextWebhookMessage,
  completeWebhookMessage,
  retryWebhookMessage,
  failWebhookMessageProcessing,
  markWebhookMessageSending,
  failWebhookMessageSend,
  expireUncertainWebhookSends,
  recordWorkerHeartbeat,
  getRecentConversationHistory,
  saveConversationReply,
  closePool
} from '../lib/account-store.js';
import { generateInstagramReply } from '../lib/ai-reply.js';
import { isWithinInstagramReplyWindow, sendInstagramTextMessage } from '../lib/instagram-send.js';
import { validateMetaGraphVersion } from '../lib/meta-graph.js';

const workerMissing = [
  !process.env.DATABASE_URL && 'DATABASE_URL',
  !/^[a-f0-9]{64}$/i.test(process.env.TOKEN_ENCRYPTION_KEY || '') && 'TOKEN_ENCRYPTION_KEY',
  !process.env.AI_API_KEY && 'AI_API_KEY'
].filter(Boolean);
if (workerMissing.length) throw new Error(`DM Pilot worker cannot start; configure: ${workerMissing.join(', ')}`);
validateMetaGraphVersion(process.env.META_GRAPH_VERSION || 'v27.0');

const pollMs = readBoundedInteger(process.env.WORKER_POLL_MS, { fallback: 3000, min: 1000, max: 60000, name: 'WORKER_POLL_MS' });
const maxAttempts = readBoundedInteger(process.env.WORKER_MAX_ATTEMPTS, { fallback: 5, min: 1, max: 10, name: 'WORKER_MAX_ATTEMPTS' });
const RECOVERY_SWEEP_INTERVAL_MS = 60_000;
let lastRecoverySweepAt = 0;
let stopping = false;
let busy = false;
let lastHeartbeatAt = 0;
const aiMinIntervalMs = readBoundedInteger(process.env.AI_MIN_REQUEST_INTERVAL_MS, {
  fallback: 4000, min: 1000, max: 60000, name: 'AI_MIN_REQUEST_INTERVAL_MS'
});
let lastAiRequestAt = 0;

async function waitForAiRequestSlot() {
  const waitMs = Math.max(0, aiMinIntervalMs - (Date.now() - lastAiRequestAt));
  if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
  lastAiRequestAt = Date.now();
}

async function processOne() {
  const item = await claimNextWebhookMessage(maxAttempts);
  if (!item) return false;
  if (!item.account.automationEnabled || !isWithinInstagramReplyWindow(item.timestamp)) {
    await completeWebhookMessage(item.id, { expectedAttempt: item.attempts });
    return true;
  }
  if (!item.account.accessToken) {
    await failWebhookMessageProcessing(item.id, item.attempts, new Error('Instagram Unified Login access token is missing; reconnect the Instagram account.'));
    console.error('DM skipped because Instagram credentials are missing; reconnect is required.');
    return true;
  }
  let reply;
  try {
    await waitForAiRequestSlot();
    const conversationHistory = await getRecentConversationHistory({
      accountId: item.accountId,
      senderId: item.senderId,
      currentInboxId: item.id,
      limit: 12
    });
    reply = await generateInstagramReply({
      incomingText: item.batchMessageText || item.messageText,
      replyInstructions: item.account.replyInstructions,
      conversationHistory
    });
  } catch (error) {
    if (!isRetryableAiError(error)) {
      await failWebhookMessageProcessing(item.id, item.attempts, error);
      console.error('DM AI generation stopped; provider rejected a non-retryable request:', JSON.stringify({
        providerStatus: error?.providerStatus || null,
        providerCode: error?.providerCode || null,
        providerMessage: error?.providerMessage || null,
        message: String(error?.message || 'Unknown AI error').slice(0, 300)
      }));
      return true;
    }
    const result = await retryWebhookMessage(item.id, item.attempts, error, maxAttempts);
    console.error('DM AI generation failed:', JSON.stringify({ status: result?.status || 'unknown', providerStatus: error?.providerStatus || null, providerCode: error?.providerCode || null, providerMessage: error?.providerMessage || null, retryAfter: error?.retryAfter || null, providerFinishReason: error?.providerFinishReason || null, message: String(error?.message || 'Unknown AI error').slice(0, 300) }));
    return true;
  }
  // Recheck after AI generation so the 24-hour window cannot expire before send reservation.
  if (!isWithinInstagramReplyWindow(item.timestamp)) {
    await completeWebhookMessage(item.id, { expectedAttempt: item.attempts });
    console.info('DM skipped because its Instagram reply window expired during AI generation.');
    return true;
  }
  if (!await markWebhookMessageSending(item.id, item.attempts)) {
    // Automation may have been disabled while the AI request was running.
    // Clear the lease instead of leaving this item processing until timeout.
    await completeWebhookMessage(item.id, { expectedAttempt: item.attempts });
    console.info('DM skipped because automation was disabled or the message was no longer eligible to send.');
    return true;
  }
  try {
    await sendInstagramTextMessage({ instagramUserId: item.account.instagramUserId, recipientId: item.senderId, accessToken: item.account.accessToken, text: reply });
  } catch (error) {
    await failWebhookMessageSend(item.id, item.attempts, error);
    console.error('DM send failed; automatic retry suppressed to avoid duplicate replies.');
    return true;
  }
  try {
    await saveConversationReply({ accountId: item.accountId, senderId: item.senderId, inboxId: item.id, replyText: reply });
  } catch (error) {
    console.error('Confirmed Instagram reply could not be added to conversation history:', error.message);
  }
  await completeWebhookMessage(item.id, { responseSent: true, expectedAttempt: item.attempts });
  return true;
}

async function loop() {
  if (busy || stopping) return;
  busy = true;
  try {
    const now = Date.now();
    if (now - lastHeartbeatAt >= 15_000) {
      await recordWorkerHeartbeat();
      lastHeartbeatAt = Date.now();
    }
    if (isRecoverySweepDue(now, lastRecoverySweepAt, RECOVERY_SWEEP_INTERVAL_MS)) {
      const recovery = await expireUncertainWebhookSends(maxAttempts);
      if (recovery.recovered_processing || recovery.failed_processing || recovery.uncertain_sends) {
        console.info('Inbox recovery sweep:', JSON.stringify(recovery));
      }
      lastRecoverySweepAt = Date.now();
    }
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
