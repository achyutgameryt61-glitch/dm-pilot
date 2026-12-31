import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('send reservation rechecks that the account is still active and automation is enabled', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function markWebhookMessageSending');
  const end = source.indexOf('\nexport async function failWebhookMessageSend', start);
  assert.notEqual(start, -1, 'send reservation function must exist');
  assert.notEqual(end, -1, 'send reservation function must have a clear boundary');
  const implementation = source.slice(start, end);
  assert.match(implementation, /EXISTS\s*\(/i);
  assert.match(implementation, /instagram_accounts/i);
  assert.match(implementation, /is_active\s*=\s*TRUE/i);
  assert.match(implementation, /account_settings/i);
  assert.match(implementation, /automation_enabled\s*=\s*TRUE/i);
});

test('worker rechecks the 24-hour reply window after AI generation and immediately before reserving a send', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const aiGeneration = source.indexOf('reply = await generateInstagramReply');
  const secondWindowCheck = source.indexOf('isWithinInstagramReplyWindow(item.timestamp)', aiGeneration);
  const sendReservation = source.indexOf('markWebhookMessageSending(item.id)', aiGeneration);
  assert.notEqual(aiGeneration, -1, 'AI generation must exist');
  assert.notEqual(secondWindowCheck, -1, 'reply window must be checked again after AI generation');
  assert.ok(secondWindowCheck < sendReservation, 'reply window recheck must happen before send reservation');
});

test('worker fails expired Meta credentials before calling the AI provider', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const expiryCheck = source.indexOf('isTokenExpired(item.account.tokenExpiresAt)');
  const aiGeneration = source.indexOf('reply = await generateInstagramReply');
  const failure = source.indexOf('failWebhookMessageProcessing(item.id', expiryCheck);
  assert.notEqual(expiryCheck, -1, 'token expiry must be checked');
  assert.notEqual(failure, -1, 'expired token must be marked for manual reconnection');
  assert.ok(expiryCheck < aiGeneration, 'expiry must be checked before spending an AI request');
  assert.ok(failure < aiGeneration, 'expired token must be failed before AI generation');
});

test('worker rechecks Meta credential expiry after AI generation and before send reservation', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const aiGeneration = source.indexOf('reply = await generateInstagramReply');
  const expiryRecheck = source.indexOf('isTokenExpired(item.account.tokenExpiresAt)', aiGeneration);
  const sendReservation = source.indexOf('markWebhookMessageSending(item.id)', aiGeneration);
  assert.notEqual(aiGeneration, -1, 'AI generation must exist');
  assert.notEqual(expiryRecheck, -1, 'credential expiry must be rechecked after AI generation');
  assert.ok(expiryRecheck < sendReservation, 'credential expiry must be checked before send reservation');
});
