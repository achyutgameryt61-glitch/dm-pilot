import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppOwnerPasswordHash, verifyAppOwnerPassword, isValidAppOwnerPasswordHash, createLoginAttemptLimiter, createRequireOwnerAuth, regenerateSessionPreservingOwnerAuth } from '../lib/app-owner-auth.js';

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

test('validates only the supported owner password hash format', async () => {
  const hash = await createAppOwnerPasswordHash('a-long-owner-password-2026');
  assert.equal(isValidAppOwnerPasswordHash(hash), true);
  assert.equal(isValidAppOwnerPasswordHash('plaintext'), false);
  assert.equal(isValidAppOwnerPasswordHash(hash + '$extra'), false);
  assert.equal(isValidAppOwnerPasswordHash(null), false);
});

test('limits repeated failed logins and resets after a successful login', () => {
  let timestamp = 1000;
  const limiter = createLoginAttemptLimiter({
    windowMs: 60_000,
    maxAttempts: 3,
    maxEntries: 10,
    now: () => timestamp
  });

  assert.equal(limiter.check('client-a').allowed, true);
  limiter.recordFailure('client-a');
  limiter.recordFailure('client-a');
  assert.equal(limiter.check('client-a').allowed, true);
  const locked = limiter.recordFailure('client-a');
  assert.equal(locked.allowed, false);
  assert.equal(locked.retryAfterSeconds, 60);
  assert.equal(limiter.check('client-b').allowed, true);

  limiter.reset('client-a');
  assert.equal(limiter.check('client-a').allowed, true);
  limiter.recordFailure('client-a');
  limiter.recordFailure('client-a');
  limiter.recordFailure('client-a');
  timestamp += 60_001;
  assert.equal(limiter.check('client-a').allowed, true);
});

test('rejects unsafe rate-limiter configuration', () => {
  assert.throws(() => createLoginAttemptLimiter({ maxAttempts: 0 }), /Invalid login limiter/);
  assert.throws(() => createLoginAttemptLimiter({ maxEntries: 0 }), /Invalid login limiter/);
});

test('owner authorization middleware blocks unauthenticated requests without leaking data', () => {
  const middleware = createRequireOwnerAuth({ enabled: true });
  let statusCode;
  let body;
  let nextCalled = false;
  const response = {
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; }
  };

  middleware({ session: {} }, response, () => { nextCalled = true; });
  assert.equal(statusCode, 401);
  assert.deepEqual(body, {
    ok: false,
    code: 'OWNER_AUTH_REQUIRED',
    error: 'DM Pilot owner login required.'
  });
  assert.equal(nextCalled, false);
});

test('owner authorization middleware permits only authenticated sessions or explicitly disabled development mode', () => {
  const enabled = createRequireOwnerAuth({ enabled: true });
  const disabled = createRequireOwnerAuth({ enabled: false });
  let calls = 0;
  const next = () => { calls += 1; };
  const response = { status() { throw new Error('should not block'); }, json() { throw new Error('should not block'); } };

  enabled({ session: { ownerAuthenticated: true } }, response, next);
  disabled({ session: {} }, response, next);
  let missingSessionBlocked = false;
  enabled({ session: undefined }, { status() { missingSessionBlocked = true; return this; }, json() { return this; } }, next);
  assert.equal(missingSessionBlocked, true);
  assert.equal(calls, 2);
});

test('OAuth session rotation preserves the authenticated DM Pilot owner', async () => {
  const req = {
    session: {
      ownerAuthenticated: true,
      oauthState: 'one-time-state',
      regenerate(callback) {
        req.session = {};
        callback(null);
      }
    }
  };
  await regenerateSessionPreservingOwnerAuth(req);
  assert.equal(req.session.ownerAuthenticated, true);
  assert.equal(req.session.oauthState, undefined);
});

test('OAuth session rotation does not promote an unauthenticated session', async () => {
  const req = {
    session: {
      regenerate(callback) {
        req.session = {};
        callback(null);
      }
    }
  };
  await regenerateSessionPreservingOwnerAuth(req);
  assert.equal(req.session.ownerAuthenticated, undefined);
});

test('OAuth session rotation propagates session-store errors', async () => {
  const req = { session: { regenerate(callback) { callback(new Error('session store unavailable')); } } };
  await assert.rejects(regenerateSessionPreservingOwnerAuth(req), /session store unavailable/);
});

test('reserves login attempts synchronously and blocks the next attempt at the limit', () => {
  let timestamp = 5000;
  const limiter = createLoginAttemptLimiter({
    windowMs: 60_000,
    maxAttempts: 2,
    maxEntries: 10,
    now: () => timestamp
  });

  // Reservation happens before asynchronous password verification begins.
  assert.equal(limiter.consumeAttempt('client-race').allowed, true);
  assert.equal(limiter.consumeAttempt('client-race').allowed, true);
  const blocked = limiter.consumeAttempt('client-race');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);

  limiter.reset('client-race');
  assert.equal(limiter.consumeAttempt('client-race').allowed, true);
  timestamp += 60_001;
  assert.equal(limiter.consumeAttempt('client-race').allowed, true);
});

test('Meta OAuth session rotation preserves customer identity and version', async () => {
  const req = {
    session: {
      customerUserId: '41',
      tenantId: '8',
      customerEmail: 'customer@example.test',
      sessionVersion: 3,
      oauthState: 'one-time-state',
      regenerate(callback) {
        req.session = {};
        callback(null);
      }
    }
  };
  await regenerateSessionPreservingOwnerAuth(req);
  assert.equal(req.session.customerUserId, '41');
  assert.equal(req.session.tenantId, '8');
  assert.equal(req.session.customerEmail, 'customer@example.test');
  assert.equal(req.session.sessionVersion, 3);
  assert.equal(req.session.oauthState, undefined);
});
