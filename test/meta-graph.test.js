import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMetaGraphUrl, validateMetaGraphVersion } from '../lib/meta-graph.js';

test('accepts only a versioned Meta Graph API version', () => {
  assert.equal(validateMetaGraphVersion('v27.0'), 'v27.0');
  for (const value of [
    '', '27.0', 'v27', 'v27.0/../evil', 'v27.0?token=x',
    'https://attacker.example', '../v27.0', null
  ]) {
    assert.throws(() => validateMetaGraphVersion(value), /Invalid Meta Graph API version/);
  }
});

test('builds Meta Graph URLs on the fixed HTTPS host', () => {
  const url = buildMetaGraphUrl('v27.0', 'me/accounts');
  assert.equal(url.href, 'https://graph.facebook.com/v27.0/me/accounts');
  assert.throws(() => buildMetaGraphUrl('v27.0', '../attacker'), /Invalid Meta Graph API path/);
  assert.throws(() => buildMetaGraphUrl('v27.0', '/me/accounts'), /Invalid Meta Graph API path/);
});
