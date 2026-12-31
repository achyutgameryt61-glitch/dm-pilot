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
      accessToken: 'user-token-secret',
      pageId: `page-${randomUUID()}`,
      pageName: 'Integration Page',
      pageAccessToken: 'page-token-secret'
    });

    const restored = await getInstagramAccount(instagramUserId);
    assert.equal(restored.accessToken, 'user-token-secret');
    assert.equal(restored.pageAccessToken, 'page-token-secret');
    assert.equal(restored.pageName, 'Integration Page');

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

    const claimed = await claimNextWebhookMessage(5);
    assert.ok(claimed);
    assert.equal(claimed.eventKey, message.eventKey);
    assert.equal(claimed.account.pageAccessToken, 'page-token-secret');
    assert.equal(claimed.account.automationEnabled, true);

    assert.equal(await markWebhookMessageSending(claimed.id, claimed.attempts), true);
    assert.equal(await completeWebhookMessage(claimed.id, {
      responseSent: true,
      expectedAttempt: claimed.attempts
    }), true);

    const inbox = await getAccountInboxMessages(account.id, 10);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].text, message.text);
    assert.equal(inbox[0].responseSent, true);
    assert.equal(inbox[0].status, 'processed');

    const analytics = await getAccountAnalytics(account.id);
    assert.equal(analytics.totalMessages, 1);
    assert.equal(analytics.totalReplies, 1);
  } finally {
    if (account) {
      await getPool().query('DELETE FROM instagram_accounts WHERE id = $1', [account.id]);
    }
    await closePool();
  }
});
