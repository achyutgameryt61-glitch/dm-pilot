import 'dotenv/config';
import { readBoundedInteger, isRecoverySweepDue, isRetryableAiError, getMissingWorkerEnvironment } from '../lib/worker-config.js';
import {
  claimNextWebhookMessage,
  completeWebhookMessage,
  retryWebhookMessage,
  failWebhookMessageProcessing,
  markWebhookMessageSending,
  failWebhookMessageSend,
  expireUncertainWebhookSends,
  recordWorkerHeartbeat,
  closePool
} from '../lib/account-store.js';
import { generateInstagramReply } from '../lib/ai-reply.js';
import { isWithinInstagramReplyWindow, sendInstagramTextMessage } from '../lib/instagram-send.js';
import { validateMetaGraphVersion } from '../lib/meta-graph.js';
import { refreshInstagramLongLivedToken } from '../lib/meta-unified-login.js';
import { claimInstagramTokensForRefresh, completeInstagramTokenRefresh, releaseInstagramTokenRefresh } from '../lib/tenant-account-store.js';

const workerMissing = getMissingWorkerEnvironment();
if (workerMissing.length) throw new Error(`DM Pilot worker cannot start; configure: ${workerMissing.join(', ')}`);
validateMetaGraphVersion(process.env.INSTAGRAM_GRAPH_VERSION || 'v27.0');

const pollMs = readBoundedInteger(process.env.WORKER_POLL_MS, { fallback: 3000, min: 1000, max: 60000, name: 'WORKER_POLL_MS' });
const maxAttempts = readBoundedInteger(process.env.WORKER_MAX_ATTEMPTS, { fallback: 5, min: 1, max: 10, name: 'WORKER_MAX_ATTEMPTS' });
const RECOVERY_SWEEP_INTERVAL_MS = 60_000;
const TOKEN_REFRESH_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastRecoverySweepAt = 0;
let lastTokenRefreshSweepAt = 0;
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

async function refreshDueInstagramTokens() {
  const dueAccounts = await claimInstagramTokensForRefresh({ limit: 10 });
  for (const account of dueAccounts) {
    try {
      const refreshed = await refreshInstagramLongLivedToken({ accessToken: account.accessToken });
      const expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000);
      const saved = await completeInstagramTokenRefresh({
        accountId: account.id,
        tenantId: account.tenantId,
        accessToken: refreshed.accessToken,
        tokenExpiresAt: expiresAt,
        leaseExpiresAt: account.leaseExpiresAt
      });
      if (!saved) throw new Error('Instagram token refresh lease was lost before the new token could be stored.');
      console.info('Instagram access token refreshed:', JSON.stringify({
        accountId: account.instagramUserId,
        expiresAt: expiresAt.toISOString()
      }));
    } catch (error) {
      await releaseInstagramTokenRefresh({
        accountId: account.id,
        tenantId: account.tenantId,
        leaseExpiresAt: account.leaseExpiresAt
      }).catch(() => {});
      console.error('Instagram access token refresh failed; the account will be retried or may require reconnecting:', JSON.stringify({
        accountId: account.instagramUserId,
        providerCode: error?.metaType || null,
        message: String(error?.message || 'Unknown token refresh error').slice(0, 240)
      }));
    }
  }
  return dueAccounts.length;
}

async function processOne() {
  const item = await claimNextWebhookMessage(maxAttempts);
  if (!item) return false;
  const tokenExpiry = item.account.tokenExpiresAt == null
    ? null
    : new Date(item.account.tokenExpiresAt).getTime();
  if (tokenExpiry !== null && (!Number.isFinite(tokenExpiry) || tokenExpiry <= Date.now())) {
    await completeWebhookMessage(item.id, { expectedAttempt: item.attempts });
    console.info('DM skipped because the Instagram access token expired or has an invalid expiry; reconnect the account.');
    return true;
  }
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
    reply = await generateInstagramReply({ incomingText: item.batchMessageText || item.messageText, replyInstructions: item.account.replyInstructions });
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
    if (isRecoverySweepDue(now, lastTokenRefreshSweepAt, TOKEN_REFRESH_SWEEP_INTERVAL_MS)) {
      lastTokenRefreshSweepAt = Date.now();
      await refreshDueInstagramTokens();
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
