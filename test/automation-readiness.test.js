import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAutomationReadiness } from '../lib/automation-readiness.js';

test('automation readiness requires every live proof before allowing enablement', () => {
  const readiness = buildAutomationReadiness({
    account: { id: 7, accessToken: 'secret' },
    settings: { replyInstructions: 'Use short friendly replies.', automationEnabled: false },
    worker: { ready: true },
    proof: { received: 1, confirmedReplies: 1 }
  });
  assert.equal(readiness.automationEnabled, false);
  assert.equal(readiness.canEnable, true);
  const withoutWorker = buildAutomationReadiness({
    account: { id: 7, accessToken: 'secret' },
    settings: { replyInstructions: 'Use short friendly replies.', automationEnabled: false },
    worker: { ready: false },
    proof: { received: 1, confirmedReplies: 1 }
  });
  assert.equal(withoutWorker.canEnable, false);
});

test('reports missing Instagram messaging access and instructions without exposing secrets', () => {
  const readiness = buildAutomationReadiness({ account: { id: 7 }, settings: {} });
  assert.equal(readiness.checks.find((check) => check.key === 'account').ready, true);
  assert.equal(readiness.checks.find((check) => check.key === 'messaging').ready, false);
  assert.equal(readiness.checks.find((check) => check.key === 'instructions').ready, false);
  assert.equal(JSON.stringify(readiness).includes('secret'), false);
});
