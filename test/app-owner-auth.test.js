import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppOwnerPasswordHash, verifyAppOwnerPassword } from '../lib/app-owner-auth.js';

test('creates a salted scrypt hash and verifies the owner password', async () => {
  const password = 'a-long-owner-password-2026';
  const first = await createAppOwnerPasswordHash(password);
  const second = await createAppOwnerPasswordHash(password);

  assert.match(first, /^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.notEqual(first, second, 'each password hash should use a fresh random salt');
  assert.equal(await verifyAppOwnerPassword(password, first), true);
  assert.equal(await verifyAppOwnerPassword('a-different-password', first), false);
});

test('rejects short or non-string passwords when creating a hash', async () => {
  await assert.rejects(createAppOwnerPasswordHash('too-short'), /12 to 1024/);
  await assert.rejects(createAppOwnerPasswordHash('x'.repeat(1025)), /12 to 1024/);
  await assert.rejects(createAppOwnerPasswordHash(null), /12 to 1024/);
});

test('rejects malformed hashes and attacker-controlled scrypt parameters', async () => {
  for (const value of [
    '',
    'plain-text-password',
    'scrypt$999999999$8$1$' + 'a'.repeat(32) + '$' + 'b'.repeat(128),
    'scrypt$32768$8$1$bad$' + 'b'.repeat(128),
    'scrypt$32768$8$1$' + 'a'.repeat(32) + '$bad',
    'scrypt$32768$8$1$' + 'a'.repeat(32) + '$' + 'b'.repeat(128) + '$extra'
  ]) {
    assert.equal(await verifyAppOwnerPassword('a-long-owner-password-2026', value), false);
  }
  assert.equal(await verifyAppOwnerPassword('short', 'not-a-hash'), false);
});
