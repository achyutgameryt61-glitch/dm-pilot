import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidInboxCursor, normalizeInboxCursor } from '../lib/inbox-pagination.js';

test('accepts positive PostgreSQL BIGINT cursors as strings', () => {
  assert.equal(normalizeInboxCursor('1'), '1');
  assert.equal(normalizeInboxCursor('9007199254740993'), '9007199254740993');
  assert.equal(normalizeInboxCursor('9223372036854775807'), '9223372036854775807');
});

test('normalizes an absent cursor to the first page', () => {
  assert.equal(normalizeInboxCursor(null), null);
  assert.equal(normalizeInboxCursor(undefined), null);
  assert.equal(normalizeInboxCursor(''), null);
});

test('rejects invalid, non-positive, and out-of-range cursors', () => {
  for (const value of ['0', '-1', '1.5', 'abc', '1abc', '9223372036854775808', '99999999999999999999']) {
    assert.equal(isValidInboxCursor(value), false, String(value));
    assert.throws(() => normalizeInboxCursor(value));
  }
});
