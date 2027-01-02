import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidInboxCursor, normalizeInboxCursor, buildInboxPage } from '../lib/inbox-pagination.js';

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


test('builds an exact inbox page and only reports more when an extra row exists', () => {
  const rows = Array.from({ length: 51 }, (_, index) => ({ id: String(100 - index) }));
  const page = buildInboxPage(rows, 50);
  assert.equal(page.messages.length, 50);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextCursor, '51');

  const finalPage = buildInboxPage(rows.slice(0, 50), 50);
  assert.equal(finalPage.messages.length, 50);
  assert.equal(finalPage.hasMore, false);
  assert.equal(finalPage.nextCursor, null);
});

test('normalizes invalid page limits and safely handles empty inbox results', () => {
  assert.deepEqual(buildInboxPage([], 50), { messages: [], hasMore: false, nextCursor: null });
  assert.equal(buildInboxPage([{ id: '9' }, { id: '8' }], 0).messages.length, 2);
});
