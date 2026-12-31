import 'dotenv/config';
import { readBoundedInteger, isRecoverySweepDue, isTokenExpired } from '../lib/worker-config.js';
import {
  claimNextWebhookMessage,
  completeWebhookMessage,
  retryWebhookMessage,
  markWebhookMessageSending,
  failWebhookMessageSend,
  failWebhookMessageProcessing,
  expireUncertainWebhookSends,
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

async function processOne() {
  const item = await claimNextWebhookMessage(maxAttempts);
  if (!item) return false;
  if (!item.account.automationEnabled || !isWithinInstagramReplyWindow(item.timestamp)) {
    await completeWebhookMessage(item.id);
    return true;
  }
  if (isTokenExpired(item.account.tokenExpiresAt)) {
    await failWebhookMessageProcessing(item.id, new Error('Meta account access token has expired; reconnect the Instagram account.'));
    console.error('DM skipped because the Meta account access token has expired; reconnect is required.');
    return true;
  }
  if (!item.account.pageId || !item.account.pageAccessToken) {
    const result = await retryWebhookMessage(item.id, new Error('Linked Facebook Page access is missing; check Meta Page permissions.'), maxAttempts);
    console.error('DM send is unavailable without a linked Page access token:', result?.status || 'unknown');
    return true;
  }
  let reply;
  try {
    reply = await generateInstagramReply({ incomingText: item.messageText, replyInstructions: item.account.replyInstructions });
  } catch (error) {
    const result = await retryWebhookMessage(item.id, error, maxAttempts);
    console.error('DM AI generation failed:', result?.status || 'unknown');
    return true;
  }
  // Recheck credential validity after AI generation before reserving a send.
  if (isTokenExpired(item.account.tokenExpiresAt)) {
    await failWebhookMessageProcessing(item.id, new Error('Meta account access token expired during reply generation; reconnect the Instagram account.'));
    console.error('DM skipped because the Meta account access token expired during reply generation.');
    return true;
  }
  // Recheck after AI generation so the 24-hour window cannot expire before send reservation.
  if (!isWithinInstagramReplyWindow(item.timestamp)) {
    await completeWebhookMessage(item.id);
    console.info('DM skipped because its Instagram reply window expired during AI generation.');
    return true;
  }
  if (!await markWebhookMessageSending(item.id)) {
    console.error('DM worker could not reserve the send attempt.');
    return true;
  }
  try {
    await sendInstagramTextMessage({ pageId: item.account.pageId, recipientId: item.senderId, pageAccessToken: item.account.pageAccessToken, text: reply });
  } catch (error) {
    await failWebhookMessageSend(item.id, error);
    console.error('DM send failed; automatic retry suppressed to avoid duplicate replies.');
    return true;
  }
  await completeWebhookMessage(item.id, { responseSent: true });
  return true;
}

async function loop() {
  if (busy || stopping) return;
  busy = true;
  try {
    const now = Date.now();
    if (isRecoverySweepDue(now, lastRecoverySweepAt, RECOVERY_SWEEP_INTERVAL_MS)) {
      await expireUncertainWebhookSends();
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
