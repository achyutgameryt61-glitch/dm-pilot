import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getPool, enqueueIncomingInstagramMessage, claimNextWebhookMessage, markWebhookMessageSending, completeWebhookMessage, closePool } from '../lib/account-store.js';
import {
  listTenantInstagramAccounts,
  getTenantInstagramAccount,
  saveTenantInstagramAccount,
  getTenantAccountSettings,
  saveTenantAccountSettings,
  getTenantAccountAnalytics,
  getTenantInboxMessages,
  reserveTenantTestReply,
  canSendTenantTestReply
} from '../lib/tenant-account-store.js';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('two customer tenants cannot list, read, configure, or reply to each other accounts and inboxes', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run tenant isolation integration tests.'
}, async () => {
  const pool = getPool();
  const suffix = randomUUID();
  let tenantA;
  let tenantB;
  try {
    tenantA = (await pool.query(
      "INSERT INTO tenants (name) VALUES ($1) RETURNING id", ['Tenant A ' + suffix]
    )).rows[0].id;
    tenantB = (await pool.query(
      "INSERT INTO tenants (name) VALUES ($1) RETURNING id", ['Tenant B ' + suffix]
    )).rows[0].id;

    const accountA = await saveTenantInstagramAccount({
      tenantId: String(tenantA),
      instagramUserId: 'tenant-a-' + suffix,
      username: 'tenant_a_private',
      accessToken: 'private-token-a'
    });
    const accountB = await saveTenantInstagramAccount({
      tenantId: String(tenantB),
      instagramUserId: 'tenant-b-' + suffix,
      username: 'tenant_b_private',
      accessToken: 'private-token-b'
    });

    assert.deepEqual(
      (await listTenantInstagramAccounts(String(tenantA))).map((account) => account.username),
      ['tenant_a_private']
    );
    assert.deepEqual(
      (await listTenantInstagramAccounts(String(tenantB))).map((account) => account.username),
      ['tenant_b_private']
    );
    assert.equal(await getTenantInstagramAccount('tenant-b-' + suffix, String(tenantA)), null);
    assert.equal(await getTenantInstagramAccount('tenant-a-' + suffix, String(tenantB)), null);
    await assert.rejects(
      saveTenantInstagramAccount({
        tenantId: String(tenantB),
        instagramUserId: 'tenant-a-' + suffix,
        username: 'tenant_a_claim_attempt',
        accessToken: 'attacker-token'
      }),
      (error) => error.code === 'INSTAGRAM_ACCOUNT_OWNED_BY_OTHER_TENANT'
    );
    assert.equal((await getTenantInstagramAccount('tenant-a-' + suffix, String(tenantA))).accessToken, 'private-token-a');

    await saveTenantAccountSettings(accountA.id, String(tenantA), {
      replyInstructions: 'Private instructions for A.',
      automationEnabled: true
    });
    await saveTenantAccountSettings(accountB.id, String(tenantB), {
      replyInstructions: 'Private instructions for B.',
      automationEnabled: true
    });
    assert.equal((await getTenantAccountSettings(accountA.id, String(tenantA))).replyInstructions, 'Private instructions for A.');
    assert.equal((await getTenantAccountSettings(accountA.id, String(tenantB))).replyInstructions, '');
    assert.equal((await getTenantAccountSettings(accountB.id, String(tenantA))).replyInstructions, '');

    const eventA = {
      eventKey: 'tenant-a-event:' + suffix,
      instagramAccountId: 'tenant-a-' + suffix,
      senderId: 'sender-a',
      text: 'Private DM for tenant A',
      timestamp: Date.now()
    };
    const eventB = {
      eventKey: 'tenant-b-event:' + suffix,
      instagramAccountId: 'tenant-b-' + suffix,
      senderId: 'sender-b',
      text: 'Private DM for tenant B',
      timestamp: Date.now()
    };
    assert.equal((await enqueueIncomingInstagramMessage(eventA)).status, 'queued');
    assert.equal((await enqueueIncomingInstagramMessage(eventB)).status, 'queued');

    const inboxA = await getTenantInboxMessages(accountA.id, String(tenantA), 20);
    const inboxB = await getTenantInboxMessages(accountB.id, String(tenantB), 20);
    assert.equal(inboxA.length, 1);
    assert.equal(inboxB.length, 1);
    assert.equal(inboxA[0].text, eventA.text);
    assert.equal(inboxB[0].text, eventB.text);
    assert.equal((await getTenantInboxMessages(accountA.id, String(tenantB), 20)).length, 0);
    assert.equal((await getTenantInboxMessages(accountB.id, String(tenantA), 20)).length, 0);

    const analyticsA = await getTenantAccountAnalytics(accountA.id, String(tenantA));
    const analyticsB = await getTenantAccountAnalytics(accountB.id, String(tenantB));
    assert.equal(analyticsA.totalMessages, 1);
    assert.equal(analyticsB.totalMessages, 1);
    assert.equal((await getTenantAccountAnalytics(accountA.id, String(tenantB))).totalMessages, 0);

    const crossTenantReply = await reserveTenantTestReply(
      inboxB[0].id, accountB.id, String(tenantA)
    );
    assert.equal(crossTenantReply, null);

    // The worker must load each account's own token and instructions, never
    // combining credentials or settings across workspaces.
    await pool.query(
      "UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = ANY($1::text[])",
      [[eventA.eventKey, eventB.eventKey]]
    );
    const claimedA = await claimNextWebhookMessage(5);
    const claimedB = await claimNextWebhookMessage(5);
    assert.ok(claimedA);
    assert.ok(claimedB);
    const workerItems = [claimedA, claimedB];
    const workerA = workerItems.find((item) => item.account.instagramUserId === 'tenant-a-' + suffix);
    const workerB = workerItems.find((item) => item.account.instagramUserId === 'tenant-b-' + suffix);
    assert.equal(workerA?.account.accessToken, 'private-token-a');
    assert.equal(workerA?.account.replyInstructions, 'Private instructions for A.');
    assert.equal(workerB?.account.accessToken, 'private-token-b');
    assert.equal(workerB?.account.replyInstructions, 'Private instructions for B.');
    for (const item of workerItems) {
      assert.equal(item.account.automationEnabled, true);
      await completeWebhookMessage(item.id, { expectedAttempt: item.attempts });
    }

    // A manually initiated one-time reply is reserved while the workspace is
    // active, but the final send gate must reject it if the workspace is
    // suspended during AI generation.
    const manualEvent = {
      eventKey: 'tenant-a-manual-send:' + suffix,
      instagramAccountId: 'tenant-a-' + suffix,
      senderId: 'sender-a-manual',
      text: 'Manual reply suspension check.',
      timestamp: Date.now()
    };
    assert.equal((await enqueueIncomingInstagramMessage(manualEvent)).status, 'queued');
    await pool.query(
      "UPDATE webhook_inbox SET received_at = NOW() - INTERVAL '5 seconds' WHERE event_key = $1",
      [manualEvent.eventKey]
    );
    const manualInbox = await getTenantInboxMessages(accountA.id, String(tenantA), 20);
    const manualMessage = manualInbox.find((item) => item.text === manualEvent.text);
    assert.ok(manualMessage);
    const manualReservation = await reserveTenantTestReply(
      manualMessage.id, accountA.id, String(tenantA)
    );
    assert.ok(manualReservation);
    assert.equal(
      await canSendTenantTestReply(
        manualReservation.id, accountA.id, String(tenantA), manualReservation.attempts
      ),
      true
    );

    await pool.query(
      "UPDATE tenants SET status = 'suspended' WHERE id = $1",
      [tenantA]
    );
    assert.equal(
      await canSendTenantTestReply(
        manualReservation.id, accountA.id, String(tenantA), manualReservation.attempts
      ),
      false,
      'manual reply send gate must reject a workspace suspended after reservation'
    );
    assert.equal(
      await completeWebhookMessage(manualReservation.id, {
        expectedAttempt: manualReservation.attempts
      }),
      true
    );
  } finally {
    if (tenantA) await pool.query('DELETE FROM tenants WHERE id = $1', [tenantA]);
    if (tenantB) await pool.query('DELETE FROM tenants WHERE id = $1', [tenantB]);
    await closePool();
  }
});

test('tenant-scoped storage refuses missing or malformed tenant context', async () => {
  await assert.rejects(listTenantInstagramAccounts(undefined), /Authenticated tenant context/);
  await assert.rejects(listTenantInstagramAccounts('not-a-tenant'), /Authenticated tenant context/);
  await assert.rejects(getTenantAccountSettings(1, null), /Authenticated tenant context/);
});


test('expired Instagram credentials block both worker and manual reply reservations', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run tenant isolation integration tests.'
}, async () => {
  const pool = getPool();
  const suffix = randomUUID();
  let tenantId;
  let account;
  try {
    tenantId = (await pool.query(
      "INSERT INTO tenants (name) VALUES ($1) RETURNING id",
      ['Expired token workspace ' + suffix]
    )).rows[0].id;
    account = await saveTenantInstagramAccount({
      tenantId: String(tenantId),
      instagramUserId: 'expired-token-' + suffix,
      username: 'expired_token_test',
      accessToken: 'expired-test-token',
      tokenExpiresAt: new Date(Date.now() - 60_000)
    });
    await saveTenantAccountSettings(account.id, String(tenantId), {
      replyInstructions: 'Reply politely.',
      automationEnabled: true
    });
    const event = {
      eventKey: 'expired-token-event:' + suffix,
      instagramAccountId: 'expired-token-' + suffix,
      senderId: 'expired-token-sender',
      text: 'This message must not be sent with expired credentials.',
      timestamp: Date.now()
    };
    assert.equal((await enqueueIncomingInstagramMessage(event)).status, 'queued');
    const inbox = await pool.query(
      'SELECT id FROM webhook_inbox WHERE event_key = $1',
      [event.eventKey]
    );
    assert.equal(inbox.rowCount, 1);
    const inboxId = inbox.rows[0].id;
    await pool.query(
      "UPDATE webhook_inbox SET status = 'processing', attempts = 1, claimed_at = NOW() WHERE id = $1",
      [inboxId]
    );
    assert.equal(
      await markWebhookMessageSending(inboxId, 1),
      false,
      'worker final send reservation must reject an expired Instagram token'
    );
    assert.equal(
      await completeWebhookMessage(inboxId, { expectedAttempt: 1 }),
      true
    );
    assert.equal(
      await reserveTenantTestReply(String(inboxId), account.id, String(tenantId)),
      null,
      'manual one-time reply reservation must reject an expired Instagram token'
    );
  } finally {
    if (account) await pool.query('DELETE FROM instagram_accounts WHERE id = $1', [account.id]);
    if (tenantId) await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await closePool();
  }
});
