import test from 'node:test';
import assert from 'node:assert/strict';
import { getPool, closePool } from '../lib/account-store.js';

test('persistent store refuses to run without DATABASE_URL', async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.throws(() => getPool(), /DATABASE_URL is required/);
  } finally {
    if (previous !== undefined) process.env.DATABASE_URL = previous;
  }
  await closePool();
});
