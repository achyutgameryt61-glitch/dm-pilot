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
  const sendReservation = source.indexOf('markWebhookMessageSending(item.id, item.attempts)', aiGeneration);
  assert.notEqual(aiGeneration, -1, 'AI generation must exist');
  assert.notEqual(secondWindowCheck, -1, 'reply window must be checked again after AI generation');
  assert.ok(secondWindowCheck < sendReservation, 'reply window recheck must happen before send reservation');
});

test('worker marks missing Instagram Unified Login credentials as a terminal configuration failure', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const guard = source.indexOf("if (!item.account.accessToken)");
  const failure = source.indexOf('failWebhookMessageProcessing(item.id', guard);
  const aiGeneration = source.indexOf('reply = await generateInstagramReply');
  assert.notEqual(guard, -1, 'Instagram access token must be checked');
  assert.notEqual(failure, -1, 'missing Instagram credentials must be marked failed');
  assert.ok(failure < aiGeneration, 'missing Instagram credentials must be handled before AI generation');
});


test('worker completes an inbox item when send reservation is declined', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const reservation = source.indexOf('if (!await markWebhookMessageSending(item.id, item.attempts))');
  const completion = source.indexOf('await completeWebhookMessage(item.id, { expectedAttempt: item.attempts });', reservation);
  const sendCall = source.indexOf('await sendInstagramTextMessage', reservation);
  assert.notEqual(reservation, -1, 'send reservation guard must exist');
  assert.notEqual(completion, -1, 'declined reservation must clear the inbox lease');
  assert.ok(completion < sendCall, 'declined reservation must be completed before any send call');
});


test('worker passes the claim attempt to every inbox state transition to fence stale workers', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  assert.match(source, /retryWebhookMessage\(item\.id, item\.attempts,/);
  assert.match(source, /failWebhookMessageProcessing\(item\.id, item\.attempts,/);
  assert.match(source, /markWebhookMessageSending\(item\.id, item\.attempts\)/);
  assert.match(source, /failWebhookMessageSend\(item\.id, item\.attempts,/);
  assert.match(source, /completeWebhookMessage\(item\.id, \{[^}]*expectedAttempt: item\.attempts/);
});

test('database inbox transitions reject stale claim attempts', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  for (const name of ['retryWebhookMessage', 'completeWebhookMessage', 'failWebhookMessageProcessing', 'markWebhookMessageSending', 'failWebhookMessageSend']) {
    const start = source.indexOf('export async function ' + name);
    const end = source.indexOf('\nexport async function', start + 30);
    assert.notEqual(start, -1, name + ' must exist');
    const implementation = source.slice(start, end === -1 ? undefined : end);
    assert.match(implementation, /attempts\s*=\s*\$\d+/, name + ' must compare the claim attempt');
  }
});


test('worker fences both post-generation skip completions to the current claim attempt', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const expiryGuard = source.indexOf("if (!isWithinInstagramReplyWindow(item.timestamp))", source.indexOf('reply = await generateInstagramReply'));
  const expiryCompletion = source.indexOf('completeWebhookMessage(item.id, { expectedAttempt: item.attempts })', expiryGuard);
  const reservationGuard = source.indexOf('if (!await markWebhookMessageSending(item.id, item.attempts))', expiryGuard);
  const reservationCompletion = source.indexOf('completeWebhookMessage(item.id, { expectedAttempt: item.attempts })', reservationGuard);
  assert.notEqual(expiryGuard, -1, 'post-generation expiry guard must exist');
  assert.ok(expiryCompletion > expiryGuard && expiryCompletion < reservationGuard,
    'expired reply window must clear only the current claim');
  assert.ok(reservationCompletion > reservationGuard,
    'declined send reservation must clear only the current claim');
});


test('worker skips AI generation when the stored Instagram token has expired', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  const tokenExpiry = source.indexOf('const tokenExpiry = item.account.tokenExpiresAt');
  const skip = source.indexOf('await completeWebhookMessage(item.id, { expectedAttempt: item.attempts })', tokenExpiry);
  const ai = source.indexOf('reply = await generateInstagramReply', tokenExpiry);
  assert.notEqual(tokenExpiry, -1, 'worker must inspect the stored token expiry');
  assert.ok(skip > tokenExpiry && skip < ai, 'expired credentials must be skipped before AI generation');
  const accountStore = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  assert.match(accountStore, /tokenExpiresAt: account\.token_expires_at/);
});
