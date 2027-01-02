import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('inbox pagination has an account-scoped descending ID index', async () => {
  const migration = await readFile(
    new URL('../db/migrations/007_inbox_cursor_index.sql', import.meta.url),
    'utf8'
  );
  assert.match(
    migration,
    /CREATE INDEX IF NOT EXISTS webhook_inbox_account_id_cursor_idx\s+ON webhook_inbox \(account_id, id DESC\)/i
  );
});
