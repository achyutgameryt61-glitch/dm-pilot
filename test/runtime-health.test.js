import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDatabaseReadiness } from '../lib/runtime-health.js';

test('reports database ready after a successful lightweight query', async () => {
  const result = await checkDatabaseReadiness({ query: async (sql) => {
    assert.equal(sql, 'SELECT 1');
    return { rows: [{ '?column?': 1 }] };
  } });
  assert.deepEqual(result, { ready: true });
});

test('reports unavailable without exposing database errors', async () => {
  const result = await checkDatabaseReadiness({ query: async () => {
    throw new Error('secret connection string must not leak');
  } });
  assert.deepEqual(result, { ready: false, reason: 'database_unavailable' });
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('reports not configured when no pool exists', async () => {
  assert.deepEqual(await checkDatabaseReadiness(null), {
    ready: false, reason: 'database_not_configured'
  });
});
