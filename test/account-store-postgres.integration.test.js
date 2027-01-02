import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
  expireUncertainWebhookSends,
  closePool
} from '../lib/account-store.js';
import { saveTenantInstagramAccount, getTenantInstagramAccount, saveTenantAccountSettings, claimInstagramTokensForRefresh, completeInstagramTokenRefresh, releaseInstagramTokenRefresh } from '../lib/tenant-account-store.js';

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
      accessToken: 'instagram-login-token-secret'
    });

    const restored = await getInstagramAccount(instagramUserId);
    assert.equal(restored.accessToken, 'instagram-login-token-secret');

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
    assert.equal(claimed.account.accessToken, 'instagram-login-token-secret');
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


test('recovery safely requeues stale processing and fails exhausted or uncertain sends', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run PostgreSQL integration tests.'
}, async () => {
  const instagramUserId = 'integration-recovery-' + randomUUID();
  let account;
  try {
    account = await saveInstagramAccount({
      instagramUserId,
      username: 'integration_recovery_test',
      accessToken: 'recovery-test-token'
    });
    const pairs = [
      { parent: 'recovery-safe-parent', child: 'recovery-safe-child' },
      { parent: 'recovery-exhausted-parent', child: 'recovery-exhausted-child' },
      { parent: 'recovery-uncertain-parent', child: 'recovery-uncertain-child' }
    ];
    const eventKeys = [];
    for (const pair of pairs) {
      for (const kind of ['parent', 'child']) {
        const eventKey = pair[kind] + ':' + randomUUID();
        eventKeys.push(eventKey);
        assert.equal((await enqueueIncomingInstagramMessage({
          eventKey,
          instagramAccountId: instagramUserId,
          senderId: pair.parent + '-sender',
          text: kind + ' recovery test message',
          timestamp: Date.now()
        })).status, 'queued');
        pair[kind + 'EventKey'] = eventKey;
      }
    }
    await getPool().query(
      `UPDATE webhook_inbox AS parent
          SET status = CASE
                WHEN parent.event_key LIKE 'recovery-uncertain-parent:%' THEN 'sending'
                ELSE 'processing'
              END,
              attempts = CASE
                WHEN parent.event_key LIKE 'recovery-exhausted-parent:%' THEN 5
                ELSE 1
              END,
              claimed_at = CASE
                WHEN parent.event_key LIKE 'recovery-uncertain-parent:%' THEN NULL
                ELSE NOW() - INTERVAL '6 minutes'
              END,
              sending_started_at = CASE
                WHEN parent.event_key LIKE 'recovery-uncertain-parent:%' THEN NOW() - INTERVAL '11 minutes'
                ELSE NULL
              END
        WHERE parent.event_key = ANY($1::text[])
          AND parent.event_key LIKE '%parent:%'`,
      [eventKeys]
    );
    for (const pair of pairs) {
      await getPool().query(
        `UPDATE webhook_inbox AS child
            SET status = 'batched', batch_leader_id = parent.id
           FROM webhook_inbox AS parent
          WHERE child.event_key = $1 AND parent.event_key = $2`,
        [pair.childEventKey, pair.parentEventKey]
      );
    }

    const recovery = await expireUncertainWebhookSends(5);
    assert.equal(Number(recovery.recovered_processing), 1);
    assert.equal(Number(recovery.failed_processing), 1);
    assert.equal(Number(recovery.uncertain_sends), 1);

    const states = await getPool().query(
      `SELECT event_key, status, last_error
         FROM webhook_inbox
        WHERE event_key = ANY($1::text[])`,
      [eventKeys]
    );
    const byKey = new Map(states.rows.map((row) => [row.event_key, row]));
    assert.equal(byKey.get(pairs[0].parentEventKey).status, 'pending');
    assert.match(byKey.get(pairs[0].parentEventKey).last_error, /safely returned to queue/);
    assert.equal(byKey.get(pairs[0].childEventKey).status, 'batched');
    assert.equal(byKey.get(pairs[1].parentEventKey).status, 'failed');
    assert.equal(byKey.get(pairs[1].childEventKey).status, 'failed');
    assert.equal(byKey.get(pairs[2].parentEventKey).status, 'failed');
    assert.equal(byKey.get(pairs[2].childEventKey).status, 'failed');
    assert.match(byKey.get(pairs[2].parentEventKey).last_error, /Send result uncertain/);
  } finally {
    if (account) {
      await getPool().query('DELETE FROM instagram_accounts WHERE id = $1', [account.id]);
    }
    await closePool();
  }
});


test('suspending a workspace blocks an already-claimed message at final send reservation', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run PostgreSQL integration tests.'
}, async () => {
  const suffix = randomUUID();
  const instagramUserId = `integration-suspended-${suffix}`;
  let tenantId;
  let account;
  try {
    const tenant = await getPool().query(
      "INSERT INTO tenants (name) VALUES ($1) RETURNING id",
      [`Suspension test workspace ${suffix}`]
    );
    tenantId = String(tenant.rows[0].id);
    account = await saveTenantInstagramAccount({
      tenantId,
      instagramUserId,
      username: 'integration_suspension_test',
      accessToken: 'suspension-test-token'
    });
    await saveTenantAccountSettings(account.id, tenantId, {
      replyInstructions: 'Reply politely.',
      automationEnabled: true
    });

    const eventKey = `suspension-check:${suffix}`;
    assert.equal((await enqueueIncomingInstagramMessage({
      eventKey,
      instagramAccountId: instagramUserId,
      senderId: 'suspension-test-sender',
      text: 'This reply must be blocked if the workspace is suspended.',
      timestamp: Date.now()
    })).status, 'queued');
    await getPool().query(
      "UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = $1",
      [eventKey]
    );

    const inboxRow = await getPool().query(
      `SELECT id FROM webhook_inbox
        WHERE event_key = $1 AND account_id = $2 AND tenant_id = $3`,
      [eventKey, account.id, tenantId]
    );
    assert.equal(inboxRow.rowCount, 1);
    const inboxId = inboxRow.rows[0].id;
    // Isolate this test from the global worker queue while simulating a
    // message already claimed and being processed.
    await getPool().query(
      `UPDATE webhook_inbox
          SET status = 'processing', attempts = 1, claimed_at = NOW()
        WHERE id = $1`,
      [inboxId]
    );

    await getPool().query(
      "UPDATE tenants SET status = 'suspended' WHERE id = $1",
      [tenantId]
    );

    assert.equal(
      await markWebhookMessageSending(inboxId, 1),
      false,
      'final reservation must reject a workspace suspended after claim'
    );
    assert.equal(
      await completeWebhookMessage(inboxId, { expectedAttempt: 1 }),
      true,
      'declined reservation must release the current processing claim'
    );
  } finally {
    if (account) {
      await getPool().query('DELETE FROM instagram_accounts WHERE id = $1', [account.id]);
    }
    if (tenantId) {
      await getPool().query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    }
    await closePool();
  }
});



test('long-lived Instagram token refresh uses an exclusive lease and stores the refreshed encrypted token', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run PostgreSQL integration tests.'
}, async () => {
  const instagramUserId = `integration-refresh-${randomUUID()}`;
  let account;
  try {
    account = await saveInstagramAccount({
      instagramUserId,
      username: 'integration_refresh_test',
      accessToken: 'old-long-lived-token',
      tokenExpiresAt: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000)
    });
    await getPool().query(
      "UPDATE instagram_accounts SET token_refresh_next_attempt_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [account.id]
    );

    const [workerA, workerB] = await Promise.all([
      claimInstagramTokensForRefresh({ limit: 100 }),
      claimInstagramTokensForRefresh({ limit: 100 })
    ]);
    const claims = [...workerA, ...workerB].filter(item => item.instagramUserId === instagramUserId);
    assert.equal(claims.length, 1, 'only one worker may hold the same account token refresh lease');
    const claim = claims[0];
    assert.equal(claim.accessToken, 'old-long-lived-token');

    const duplicateClaim = await claimInstagramTokensForRefresh({ limit: 100 });
    assert.equal(duplicateClaim.some(item => item.instagramUserId === instagramUserId), false,
      'an unexpired lease must prevent a duplicate refresh');

    // Simulate worker A pausing beyond its lease, then worker B claiming the
    // account. A stale completion must not overwrite worker B's newer token.
    await getPool().query(
      "UPDATE instagram_accounts SET token_refresh_lease_expires_at = NOW() - INTERVAL '1 second', token_refresh_next_attempt_at = NOW() WHERE id = $1",
      [account.id]
    );
    const replacementClaims = await claimInstagramTokensForRefresh({ limit: 100 });
    const replacement = replacementClaims.find(item => item.instagramUserId === instagramUserId);
    assert.ok(replacement, 'a second worker should claim an expired refresh lease');
    assert.notEqual(replacement.leaseId, claim.leaseId);

    const newExpiry = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    assert.equal(await completeInstagramTokenRefresh({
      accountId: claim.id,
      tenantId: claim.tenantId,
      accessToken: 'stale-worker-token',
      tokenExpiresAt: newExpiry,
      leaseId: claim.leaseId
    }), false, 'a stale worker must not complete after another worker owns the lease');
    assert.equal(await releaseInstagramTokenRefresh({
      accountId: claim.id,
      tenantId: claim.tenantId,
      leaseId: claim.leaseId
    }), false, 'a stale worker must not release another worker lease');
    assert.equal(await completeInstagramTokenRefresh({
      accountId: replacement.id,
      tenantId: replacement.tenantId,
      accessToken: 'refreshed-long-lived-token',
      tokenExpiresAt: newExpiry,
      leaseId: replacement.leaseId
    }), true);

    const restored = await getInstagramAccount(instagramUserId);
    assert.equal(restored.accessToken, 'refreshed-long-lived-token');
    assert.equal(new Date(restored.tokenExpiresAt).getTime(), newExpiry.getTime());

    const notDue = await claimInstagramTokensForRefresh({ limit: 100 });
    assert.equal(notDue.some(item => item.instagramUserId === instagramUserId), false,
      'a refreshed token must not be claimed again until its next refresh window');
  } finally {
    if (account) {
      await getPool().query('DELETE FROM instagram_accounts WHERE instagram_user_id = $1', [instagramUserId]);
    }
    await closePool();
  }
});


test('Instagram Login cutover disables legacy credentials and automation while preserving inbox history', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run Instagram Login cutover integration tests.'
}, async () => {
  const pool = getPool();
  const client = await pool.connect();
  const suffix = randomUUID();
  let tenantId;
  let transactionOpen = true;
  let clientReleased = false;
  try {
    await client.query('BEGIN');
    tenantId = (await client.query(
      'INSERT INTO tenants (name) VALUES ($1) RETURNING id',
      ['Instagram Login cutover workspace ' + suffix]
    )).rows[0].id;
    const accountId = (await client.query(
      `INSERT INTO instagram_accounts
         (tenant_id, instagram_user_id, username, encrypted_access_token, token_expires_at,
          page_id, page_name, encrypted_page_access_token, auth_provider, is_active)
       VALUES ($1, $2, 'legacy_cutover_test', '{"ciphertext":"legacy-token"}'::jsonb,
               NOW() + INTERVAL '30 days', 'old-page-id', 'old page',
               '{"ciphertext":"legacy-page-token"}'::jsonb, 'legacy_unified_login', TRUE)
       RETURNING id`,
      [tenantId, 'legacy-cutover-' + suffix]
    )).rows[0].id;
    await client.query(
      `INSERT INTO account_settings
         (account_id, tenant_id, reply_instructions, automation_enabled)
       VALUES ($1, $2, 'Preserve this reply style.', TRUE)`,
      [accountId, tenantId]
    );
    const eventKey = 'legacy-cutover-history:' + suffix;
    await client.query(
      `INSERT INTO webhook_inbox
         (event_key, account_id, tenant_id, sender_instagram_id, message_text, meta_timestamp)
       VALUES ($1, $2, $3, 'historical-sender', 'Keep this historical DM.', $4)`,
      [eventKey, accountId, tenantId, Date.now()]
    );

    const migration = await readFile(
      new URL('../db/migrations/020_instagram_login_credential_cutover.sql', import.meta.url),
      'utf8'
    );
    await client.query(migration);

    const account = (await client.query(
      `SELECT auth_provider, is_active, encrypted_access_token, token_expires_at,
              token_refresh_lease_id, page_id, page_name, encrypted_page_access_token
         FROM instagram_accounts WHERE id = $1`,
      [accountId]
    )).rows[0];
    assert.equal(account.auth_provider, 'legacy_unified_login');
    assert.equal(account.is_active, false);
    assert.deepEqual(account.encrypted_access_token, {});
    assert.ok(new Date(account.token_expires_at).getTime() <= Date.now());
    assert.equal(account.token_refresh_lease_id, null);
    assert.equal(account.page_id, null);
    assert.equal(account.page_name, null);
    assert.equal(account.encrypted_page_access_token, null);

    const settings = (await client.query(
      'SELECT reply_instructions, automation_enabled FROM account_settings WHERE account_id = $1',
      [accountId]
    )).rows[0];
    assert.equal(settings.reply_instructions, 'Preserve this reply style.');
    assert.equal(settings.automation_enabled, false);

    const history = await client.query(
      'SELECT message_text FROM webhook_inbox WHERE account_id = $1 AND event_key = $2',
      [accountId, eventKey]
    );
    assert.equal(history.rowCount, 1);
    assert.equal(history.rows[0].message_text, 'Keep this historical DM.');

    // Reconnect the same professional account using Instagram Login. The
    // canonical Instagram user ID must reactivate the same row and retain
    // the existing inbox/reply instructions; automation stays off.
    await client.query('COMMIT');
    transactionOpen = false;
    client.release();
    clientReleased = true;

    const reconnected = await saveTenantInstagramAccount({
      tenantId: String(tenantId),
      instagramUserId: 'legacy-cutover-' + suffix,
      username: 'instagram_login_reconnected',
      accessToken: 'fresh-instagram-login-token',
      tokenExpiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
    });
    assert.equal(String(reconnected.id), String(accountId), 'reconnect must reuse the same account row');

    const activeAccount = await getTenantInstagramAccount(
      'legacy-cutover-' + suffix,
      String(tenantId)
    );
    assert.equal(activeAccount.isActive, true);
    assert.equal(activeAccount.accessToken, 'fresh-instagram-login-token');

    const retainedSettings = await pool.query(
      'SELECT reply_instructions, automation_enabled FROM account_settings WHERE account_id = $1',
      [accountId]
    );
    assert.equal(retainedSettings.rows[0].reply_instructions, 'Preserve this reply style.');
    assert.equal(retainedSettings.rows[0].automation_enabled, false);

    const retainedHistory = await pool.query(
      'SELECT message_text FROM webhook_inbox WHERE account_id = $1 AND event_key = $2',
      [accountId, eventKey]
    );
    assert.equal(retainedHistory.rowCount, 1);
    assert.equal(retainedHistory.rows[0].message_text, 'Keep this historical DM.');
  } finally {
    if (!clientReleased) {
      if (transactionOpen) {
        try { await client.query('ROLLBACK'); } catch {}
      }
      client.release();
    }
    if (tenantId) {
      await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]).catch(() => {});
    }
    await closePool();
  }
});
