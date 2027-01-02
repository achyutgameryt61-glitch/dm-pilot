import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readBoundedInteger, isRecoverySweepDue, getRetryDelaySeconds, isRetryableAiError, getMissingWorkerEnvironment, getMissingEmailWorkerEnvironment } from '../lib/worker-config.js';

test('uses defaults when worker settings are absent', () => {
  assert.equal(readBoundedInteger(undefined, { fallback: 3000, min: 1000, max: 60000, name: 'WORKER_POLL_MS' }), 3000);
});

test('accepts valid bounded worker settings', () => {
  assert.equal(readBoundedInteger('1500', { fallback: 3000, min: 1000, max: 60000, name: 'WORKER_POLL_MS' }), 1500);
  assert.equal(readBoundedInteger('5', { fallback: 5, min: 1, max: 10, name: 'WORKER_MAX_ATTEMPTS' }), 5);
});

test('rejects malformed, fractional, unsafe and out-of-range settings', () => {
  for (const value of ['NaN', 'Infinity', '1.5', '0', '-1', '999999999999999999999', '60001']) {
    assert.throws(() => readBoundedInteger(value, { fallback: 3000, min: 1000, max: 60000, name: 'WORKER_POLL_MS' }), /WORKER_POLL_MS must be an integer/);
  }
  assert.throws(() => readBoundedInteger('11', { fallback: 5, min: 1, max: 10, name: 'WORKER_MAX_ATTEMPTS' }), /WORKER_MAX_ATTEMPTS must be an integer/);
});

test('bounds the PostgreSQL connection pool size', () => {
  assert.equal(readBoundedInteger(undefined, { fallback: 5, min: 1, max: 20, name: 'DB_POOL_MAX' }), 5);
  assert.equal(readBoundedInteger('12', { fallback: 5, min: 1, max: 20, name: 'DB_POOL_MAX' }), 12);
  for (const value of ['0', '21', '2.5', 'NaN']) assert.throws(() => readBoundedInteger(value, { fallback: 5, min: 1, max: 20, name: 'DB_POOL_MAX' }), /DB_POOL_MAX must be an integer/);
});

test('runs the recovery sweep at startup and then at most once per interval', () => {
  assert.equal(isRecoverySweepDue(100_000, 0), true);
  assert.equal(isRecoverySweepDue(159_999, 100_000), false);
  assert.equal(isRecoverySweepDue(160_000, 100_000), true);
  assert.equal(isRecoverySweepDue(99_000, 100_000), false);
});

test('rejects invalid recovery sweep timing values', () => {
  assert.throws(() => isRecoverySweepDue(NaN, 0), /timing values must be finite/);
  assert.throws(() => isRecoverySweepDue(100, 100, 0), /interval must be positive/);
});


test('backs off more gently for AI rate limits and respects Retry-After', () => {
  assert.equal(getRetryDelaySeconds({ attempt: 1, providerStatus: 429, nowMs: 1_000 }), 60);
  assert.equal(getRetryDelaySeconds({ attempt: 3, providerStatus: 429, nowMs: 1_000 }), 240);
  assert.equal(getRetryDelaySeconds({ attempt: 3, providerStatus: 500, nowMs: 1_000 }), 20);
  assert.equal(getRetryDelaySeconds({ attempt: 2, providerStatus: 429, retryAfter: '120', nowMs: 1_000 }), 120);
  assert.equal(getRetryDelaySeconds({ attempt: 1, retryAfter: new Date(91_000).toUTCString(), nowMs: 1_000 }), 90);
  assert.equal(getRetryDelaySeconds({ attempt: 1, retryAfter: '99999', nowMs: 1_000 }), 86400);
});

test('rejects invalid retry timing inputs', () => {
  assert.throws(() => getRetryDelaySeconds({ attempt: 0 }), /Retry timing inputs are invalid/);
  assert.throws(() => getRetryDelaySeconds({ attempt: 1, nowMs: NaN }), /Retry timing inputs are invalid/);
});


test('retries transient AI failures but stops retrying permanent provider rejections', () => {
  for (const status of [408, 409, 425, 429, 500, 502, 503, 599]) {
    assert.equal(isRetryableAiError({ providerStatus: status }), true, `status ${status}`);
  }
  for (const status of [400, 401, 403, 404, 405, 422]) {
    assert.equal(isRetryableAiError({ providerStatus: status }), false, `status ${status}`);
  }
  assert.equal(isRetryableAiError(new Error('network timeout')), true);
  assert.equal(isRetryableAiError({ providerStatus: null }), true);
});


test('worker startup reports missing credentials without exposing their values', () => {
  assert.deepEqual(getMissingWorkerEnvironment({}), ['DATABASE_URL', 'TOKEN_ENCRYPTION_KEY', 'AI_API_KEY']);
  assert.deepEqual(getMissingWorkerEnvironment({
    DATABASE_URL: 'postgres://example',
    TOKEN_ENCRYPTION_KEY: 'not-a-valid-key',
    AI_API_KEY: 'example-key'
  }), ['TOKEN_ENCRYPTION_KEY']);
  assert.deepEqual(getMissingWorkerEnvironment({
    DATABASE_URL: 'postgres://example',
    TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    AI_API_KEY: 'example-key'
  }), []);
});

test('start supervisor skips the worker instead of restarting it when worker config is absent', async () => {
  const source = await readFile(new URL('../scripts/start-all.js', import.meta.url), 'utf8');
  assert.ok(source.includes("import 'dotenv/config'"));
  assert.ok(source.includes('getMissingWorkerEnvironment(process.env)'));
  assert.ok(source.includes('if (workerMissing.length)'));
  assert.ok(source.includes("startChild('worker', ['scripts/worker.js'])"));
});

test('email worker reports missing delivery settings without exposing their values', () => {
  assert.deepEqual(getMissingEmailWorkerEnvironment({}), [
    'DATABASE_URL', 'TOKEN_ENCRYPTION_KEY', 'RESEND_API_KEY', 'EMAIL_FROM', 'APP_ORIGIN'
  ]);
  assert.deepEqual(getMissingEmailWorkerEnvironment({
    DATABASE_URL: 'postgres://example',
    TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    RESEND_API_KEY: 'server-only-key',
    EMAIL_FROM: 'DM Pilot <verified@example.test>',
    APP_ORIGIN: 'https://dm-pilot.example.test'
  }), []);
});

test('start supervisor restarts a failed child under its original worker name and command', async () => {
  const source = await readFile(new URL('../scripts/start-all.js', import.meta.url), 'utf8');
  assert.ok(source.includes("startChild(name, args)"));
  assert.ok(source.includes("if (!stopping && !serverExited) startChild(name, args);"));
  assert.ok(source.includes("startChild('email-worker', ['scripts/email-worker.js'])"));
  assert.ok(source.includes('getMissingEmailWorkerEnvironment(process.env)'));
});
