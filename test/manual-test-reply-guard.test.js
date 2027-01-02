import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('manual one-time reply rechecks window and workspace after AI generation before Meta send', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = server.indexOf("app.post('/api/inbox/:id/test-reply'");
  const end = server.indexOf("\napp.get('/api/automation/status'", start);
  assert.notEqual(start, -1, 'manual test-reply route must exist');
  assert.notEqual(end, -1, 'manual test-reply route must have a clear boundary');
  const route = server.slice(start, end);
  const ai = route.indexOf('generateInstagramReply');
  const recheckWindow = route.indexOf('isWithinInstagramReplyWindow(reserved.timestamp)', ai);
  const recheckWorkspace = route.indexOf('canSendTenantTestReply(', ai);
  const metaSend = route.indexOf('sendInstagramTextMessage', ai);
  assert.ok(ai >= 0, 'manual route must generate the AI reply');
  assert.ok(recheckWindow > ai, 'reply window must be checked again after AI generation');
  assert.ok(recheckWorkspace > recheckWindow, 'workspace/account must be revalidated after the reply-window check');
  assert.ok(metaSend > recheckWorkspace, 'Meta send must happen only after both final checks');
});

test('manual reply reservation and final gate require an active tenant and active Instagram account', async () => {
  const source = await readFile(new URL('../lib/tenant-account-store.js', import.meta.url), 'utf8');
  const reserveStart = source.indexOf('export async function reserveTenantTestReply');
  const finalGateStart = source.indexOf('export async function canSendTenantTestReply');
  const finalGateEnd = source.indexOf('\nexport async function', finalGateStart + 30);
  assert.notEqual(reserveStart, -1);
  assert.notEqual(finalGateStart, -1);
  const reserve = source.slice(reserveStart, finalGateStart);
  const finalGate = source.slice(finalGateStart, finalGateEnd === -1 ? undefined : finalGateEnd);
  for (const implementation of [reserve, finalGate]) {
    assert.match(implementation, /JOIN tenants AS tenant/i);
    assert.match(implementation, /tenant\.status = 'active'/i);
    assert.match(implementation, /account\.is_active = TRUE/i);
    assert.match(implementation, /account\.tenant_id = inbox\.tenant_id/i);
    assert.match(implementation, /account\.token_expires_at IS NULL OR account\.token_expires_at > NOW\(\)/i);
  }
  assert.match(finalGate, /inbox\.status = 'sending'/i);
  assert.match(finalGate, /inbox\.attempts = \$4/i);
});

test('automatic worker final send reservation also requires an active workspace', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function markWebhookMessageSending');
  const end = source.indexOf('\nexport async function failWebhookMessageSend', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  assert.match(implementation, /JOIN tenants AS tenant/i);
  assert.match(implementation, /tenant\.status = 'active'/i);
  assert.match(implementation, /account\.tenant_id = inbox\.tenant_id/i);
  assert.match(implementation, /settings\.automation_enabled = TRUE/i);
  assert.match(implementation, /account\.token_expires_at IS NULL OR account\.token_expires_at > NOW\(\)/i);
});
