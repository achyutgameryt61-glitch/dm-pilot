import test from 'node:test';
import assert from 'node:assert/strict';
import { readBoundedInteger, isRecoverySweepDue, isTokenExpired } from '../lib/worker-config.js';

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

test('detects expired credentials and safely handles missing expiry values', () => {
  const now = Date.parse('2026-12-31T12:00:00.000Z');
  assert.equal(isTokenExpired('2026-12-31T11:59:59.000Z', now), true);
  assert.equal(isTokenExpired('2026-12-31T12:00:00.000Z', now), true);
  assert.equal(isTokenExpired('2026-12-31T12:00:01.000Z', now), false);
  assert.equal(isTokenExpired(null, now), false);
  assert.equal(isTokenExpired(undefined, now), false);
  assert.equal(isTokenExpired('not-a-date', now), true);
  assert.throws(() => isTokenExpired(null, NaN), /finite current time/);
});
