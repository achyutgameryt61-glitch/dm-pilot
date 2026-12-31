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
