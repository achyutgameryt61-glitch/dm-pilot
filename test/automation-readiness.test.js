import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAutomationReadiness } from '../lib/automation-readiness.js';

test('automation readiness never enables sending from the preview build', () => {
  const readiness = buildAutomationReadiness({ account: { id: 7, pageId: 'page-1', pageAccessToken: 'secret' }, settings: { replyInstructions: 'Use short friendly replies.', automationEnabled: true } });
  assert.equal(readiness.automationEnabled, false);
  assert.equal(readiness.canEnable, false);
  assert.equal(readiness.checks.find((check) => check.key === 'worker').ready, false);
});

test('reports missing Page access and instructions without exposing secrets', () => {
  const readiness = buildAutomationReadiness({ account: { id: 7 }, settings: {} });
  assert.equal(readiness.checks.find((check) => check.key === 'account').ready, true);
  assert.equal(readiness.checks.find((check) => check.key === 'page').ready, false);
  assert.equal(readiness.checks.find((check) => check.key === 'instructions').ready, false);
  assert.equal(JSON.stringify(readiness).includes('secret'), false);
});
