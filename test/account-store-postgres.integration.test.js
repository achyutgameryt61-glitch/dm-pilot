import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  getPool,
  saveInstagramAccount,
  getInstagramAccount,
  saveAccountSettings,
  enqueueIncomingInstagramMessage,
  claimNextWebhookMessage,
  retryWebhookMessage,
  markWebhookMessageSending,
  completeWebhookMessage,
  getAccountInboxMessages,
  getAccountAnalytics,
  closePool
} from '../lib/account-store.js';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('PostgreSQL persists encrypted account credentials and the complete inbox lifecycle', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run PostgreSQL integration tests.'
}, async () => {
  const instagramUserId = `integration-${randomUUID()}`;
  let account;
  try {
    account = await saveInstagramAccount({
      instagramUserId,
      username: 'integration_test',
      accessToken: 'unified-login-token-secret'
    });

    const restored = await getInstagramAccount(instagramUserId);
    assert.equal(restored.accessToken, 'unified-login-token-secret');

    await saveAccountSettings(account.id, {
      replyInstructions: 'Reply politely.',
      automationEnabled: true
    });

    const message = {
      eventKey: `integration:${randomUUID()}`,
      instagramAccountId: instagramUserId,
      senderId: 'sender-123',
      text: 'Hello from the PostgreSQL integration test.',
      timestamp: Date.now()
    };
    const queued = await enqueueIncomingInstagramMessage(message);
    assert.equal(queued.status, 'queued');
    assert.equal((await enqueueIncomingInstagramMessage(message)).status, 'duplicate');
    const followup = {
      ...message,
      eventKey: `integration-followup:${randomUUID()}`,
      text: 'And here is my second quick message.'
    };
    assert.equal((await enqueueIncomingInstagramMessage(followup)).status, 'queued');
    // The worker waits for a short quiet period so rapid messages can be grouped.
    await getPool().query(
      "UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = ANY($1::text[])",
      [[message.eventKey, followup.eventKey]]
    );

    const claimed = await claimNextWebhookMessage(5);
    assert.ok(claimed);
    assert.equal(claimed.eventKey, message.eventKey);
    assert.match(claimed.batchMessageText, /Hello from the PostgreSQL integration test/);
    assert.match(claimed.batchMessageText, /second quick message/);
    assert.equal(claimed.batchMessageIds.length, 1);
    assert.equal(claimed.account.accessToken, 'unified-login-token-secret');
    assert.equal(claimed.account.automationEnabled, true);

    // A temporary AI failure must retain the grouped text and member IDs for retry.
    assert.equal((await retryWebhookMessage(claimed.id, claimed.attempts, new Error('temporary test failure'), 5)).status, 'pending');
    await getPool().query('UPDATE webhook_inbox SET next_attempt_at = NOW() WHERE id = $1', [claimed.id]);
    const retried = await claimNextWebhookMessage(5);
    assert.equal(retried.id, claimed.id);
    assert.match(retried.batchMessageText, /second quick message/);
    assert.equal(retried.batchMessageIds.length, 1);

    assert.equal(await markWebhookMessageSending(retried.id, retried.attempts), true);
    assert.equal(await completeWebhookMessage(retried.id, {
      responseSent: true,
      expectedAttempt: retried.attempts
    }), true);

    const inbox = await getAccountInboxMessages(account.id, 10);
    assert.equal(inbox.length, 2);
    const leader = inbox.find((item) => item.text === message.text);
    const grouped = inbox.find((item) => item.text === followup.text);
    assert.equal(leader.responseSent, true);
    assert.equal(leader.status, 'processed');
    assert.equal(grouped.responseSent, false);
    assert.equal(grouped.status, 'processed');

    const analytics = await getAccountAnalytics(account.id);
    assert.equal(analytics.totalMessages, 2);
    assert.equal(analytics.totalReplies, 1);

    // A stale worker must not reserve or complete a message after its lease
    // has been reclaimed by a newer attempt.
    const staleEvent = {
      ...message,
      eventKey: `integration-stale:${randomUUID()}`,
      text: 'Stale worker fencing check.'
    };
    assert.equal((await enqueueIncomingInstagramMessage(staleEvent)).status, 'queued');
    await getPool().query("UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = $1", [staleEvent.eventKey]);
    const staleClaim = await claimNextWebhookMessage(5);
    assert.equal(staleClaim.eventKey, staleEvent.eventKey);
    await getPool().query(
      'UPDATE webhook_inbox SET attempts = attempts + 1 WHERE id = $1',
      [staleClaim.id]
    );
    assert.equal(await markWebhookMessageSending(staleClaim.id, staleClaim.attempts), false);
    assert.equal(await completeWebhookMessage(staleClaim.id, {
      expectedAttempt: staleClaim.attempts
    }), false);
    // This deliberately simulated stale lease must not block later scenarios.
    // Production recovery returns it to pending after the lease timeout.
    await getPool().query(
      "UPDATE webhook_inbox SET status = 'failed', claimed_at = NULL WHERE id = $1",
      [staleClaim.id]
    );

    // Turning automation off while an item is processing must block the
    // final send reservation in the database, not just in worker memory.
    await saveAccountSettings(account.id, {
      replyInstructions: 'Reply politely.',
      automationEnabled: false
    });
    const disabledEvent = {
      ...message,
      eventKey: `integration-disabled:${randomUUID()}`,
      text: 'Automation-disabled reservation check.'
    };
    assert.equal((await enqueueIncomingInstagramMessage(disabledEvent)).status, 'queued');
    await getPool().query("UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = $1", [disabledEvent.eventKey]);
    const disabledClaim = await claimNextWebhookMessage(5);
    assert.equal(disabledClaim.eventKey, disabledEvent.eventKey);
    assert.equal(await markWebhookMessageSending(disabledClaim.id, disabledClaim.attempts), false);
    assert.equal(await completeWebhookMessage(disabledClaim.id, {
      expectedAttempt: disabledClaim.attempts
    }), true);
  } finally {
    if (account) {
      await getPool().query('DELETE FROM instagram_accounts WHERE id = $1', [account.id]);
    }
    await closePool();
  }
});


test('concurrent workers cannot split one sender burst into overlapping AI batches', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run PostgreSQL integration tests.'
}, async () => {
  const instagramUserId = `integration-batch-${randomUUID()}`;
  let account;
  try {
    account = await saveInstagramAccount({
      instagramUserId,
      username: 'integration_batch_test',
      accessToken: 'batch-test-token'
    });
    const base = {
      instagramAccountId: instagramUserId,
      senderId: 'same-sender-concurrency-test',
      timestamp: Date.now()
    };
    const events = [
      { ...base, eventKey: `batch-a:${randomUUID()}`, text: 'First rapid message.' },
      { ...base, eventKey: `batch-b:${randomUUID()}`, text: 'Second rapid message.' },
      { ...base, eventKey: `batch-c:${randomUUID()}`, text: 'Third rapid message.' }
    ];
    for (const event of events) {
      assert.equal((await enqueueIncomingInstagramMessage(event)).status, 'queued');
    }
    await getPool().query(
      "UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = ANY($1::text[])",
      [events.map((event) => event.eventKey)]
    );

    const [workerA, workerB] = await Promise.all([
      claimNextWebhookMessage(5),
      claimNextWebhookMessage(5)
    ]);
    const claims = [workerA, workerB].filter(Boolean);
    assert.equal(claims.length, 1, 'only one worker may claim a burst from this sender');
    assert.match(claims[0].batchMessageText, /First rapid message/);
    assert.match(claims[0].batchMessageText, /Second rapid message/);
    assert.match(claims[0].batchMessageText, /Third rapid message/);
    assert.equal(claims[0].batchMessageIds.length, 2);
  } finally {
    if (account) {
      await getPool().query('DELETE FROM instagram_accounts WHERE id = $1', [account.id]);
    }
    await closePool();
  }
});
