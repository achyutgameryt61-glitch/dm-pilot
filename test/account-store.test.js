import test from 'node:test';
import assert from 'node:assert/strict';
import { getPool, closePool } from '../lib/account-store.js';
import { readFile } from 'node:fs/promises';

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

test('PostgreSQL pool applies the configured connection limit', async () => {
  const previousUrl = process.env.DATABASE_URL;
  const previousMax = process.env.DB_POOL_MAX;
  process.env.DATABASE_URL = 'postgres://dm-pilot:test@127.0.0.1:5432/dm_pilot_test';
  try {
    for (const value of ['1', '20']) {
      process.env.DB_POOL_MAX = value;
      const pool = getPool();
      assert.equal(pool.options.max, Number(value));
      assert.equal(pool.options.statement_timeout, 15_000);
      assert.equal(pool.options.idle_in_transaction_session_timeout, 30_000);
      await closePool();
    }
  } finally {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    if (previousMax === undefined) delete process.env.DB_POOL_MAX;
    else process.env.DB_POOL_MAX = previousMax;
    await closePool();
  }
});

test('PostgreSQL pool rejects an out-of-range connection limit', async () => {
  const previousUrl = process.env.DATABASE_URL;
  const previousMax = process.env.DB_POOL_MAX;
  process.env.DATABASE_URL = 'postgres://dm-pilot:test@127.0.0.1:5432/dm_pilot_test';
  try {
    process.env.DB_POOL_MAX = '21';
    assert.throws(() => getPool(), /DB_POOL_MAX must be an integer between 1 and 20/);
  } finally {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    if (previousMax === undefined) delete process.env.DB_POOL_MAX;
    else process.env.DB_POOL_MAX = previousMax;
    await closePool();
  }
});

test('claimed inbox items with undecryptable Instagram credentials are failed instead of retried forever', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function claimNextWebhookMessage');
  const end = source.indexOf('\nexport async function completeWebhookMessage', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  assert.match(implementation, /decryptToken\(account\.encrypted_access_token\)/);
  
  assert.match(implementation, /status = 'failed'[\s\S]*Stored Instagram credentials could not be decrypted/);
  assert.match(implementation, /return null;/);
});


test('inactive Instagram accounts clear their processing lease when inbox items fail', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function claimNextWebhookMessage');
  const end = source.indexOf('\nexport async function completeWebhookMessage', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  assert.match(implementation, /SET status = 'failed', claimed_at = NULL,[\s\S]*Instagram account is no longer active/);
  assert.match(implementation, /WHERE id = \$1 AND status = 'processing'/);
});


test('claim-time account and credential failures are fenced to the claimed attempt', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function claimNextWebhookMessage');
  const end = source.indexOf('export async function completeWebhookMessage', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  const fencedFailureUpdates = implementation.match(/WHERE id = \$1 AND status = 'processing' AND attempts = \$2/g) || [];
  assert.equal(fencedFailureUpdates.length, 2, 'all claim-time failure updates must compare the attempt number');
  assert.match(implementation, /\[row\.id, row\.attempts\]/);
});


test('inbox batch claims serialize by account and sender before locking message rows', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function claimNextWebhookMessage');
  const end = source.indexOf('export async function completeWebhookMessage', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  const advisoryLock = implementation.indexOf('pg_advisory_xact_lock');
  const rowLock = implementation.indexOf('FOR UPDATE OF candidate');
  assert.notEqual(advisoryLock, -1, 'claims must acquire a sender-scoped transaction lock');
  assert.notEqual(rowLock, -1, 'message row must be locked before it is claimed');
  assert.ok(advisoryLock < rowLock, 'sender lock must be acquired before any message row lock');
  assert.match(implementation, /hashtextextended\(\$1::text \|\| ':' \|\| \$2::text, 0\)/);
  assert.match(implementation, /active\.status IN \('processing', 'sending'\)/);
  assert.match(implementation, /active\.account_id = candidate\.account_id/);
  assert.match(implementation, /active\.sender_instagram_id = candidate\.sender_instagram_id/);
});

test('batch construction remains scoped to the same account and sender and is bounded', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function claimNextWebhookMessage');
  const end = source.indexOf('export async function completeWebhookMessage', start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /WHERE account_id = \$1[\s\S]*AND sender_instagram_id = \$2/);
  assert.match(implementation, /LIMIT 7/);
  assert.match(implementation, /batch_message_ids = \$2::bigint\[\], batch_message_text = \$3/);
});


test('recovery requeues stale pre-send processing but never retries uncertain sends', async () => {
  const source = await readFile(new URL('../lib/account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function expireUncertainWebhookSends');
  const end = source.indexOf('export async function reserveOneOffTestReply', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  assert.match(implementation, /status = CASE WHEN attempts >= \$1 THEN 'failed' ELSE 'pending' END/);
  assert.match(implementation, /claimed_at = NULL/);
  assert.match(implementation, /status = 'processing'[\s\S]*claimed_at < NOW\(\) - INTERVAL '5 minutes'/);
  assert.match(implementation, /status = 'sending'[\s\S]*sending_started_at < NOW\(\) - INTERVAL '10 minutes'/);
  assert.match(implementation, /Send result uncertain after worker stopped; manual review required/);
  assert.match(implementation, /recovered_processing/);
  assert.match(implementation, /uncertain_sends/);
});

test('worker passes its configured attempt limit into stale-job recovery', async () => {
  const source = await readFile(new URL('../scripts/worker.js', import.meta.url), 'utf8');
  assert.match(source, /expireUncertainWebhookSends\(maxAttempts\)/);
});


test('native account discovery returns only active account IDs and usernames', async () => {
  const source = await readFile(new URL('../lib/tenant-account-store.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function listTenantInstagramAccounts');
  const end = source.indexOf('export async function getTenantInstagramAccount', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const implementation = source.slice(start, end);
  assert.match(implementation, /tenant_id = \$1 AND is_active = TRUE/);
  assert.match(implementation, /instagram_user_id, username/);
  assert.doesNotMatch(implementation, /encrypted_access_token|accessToken|decryptToken/);
});

test('native account discovery and selection remain behind workspace auth and same-origin checks', async () => {
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /app\.use\('\/api', limitHttpRequests, requireWorkspaceAuth\)/);
  assert.match(source, /app\.get\('\/api\/accounts\/available', requireSameOrigin/);
  assert.match(source, /app\.post\('\/api\/accounts\/select', requireSameOrigin/);
  const start = source.indexOf("app.post('/api/accounts/select'");
  const end = source.indexOf("app.post('/api/disconnect'", start);
  const selection = source.slice(start, end);
  assert.match(selection, /getTenantInstagramAccount\(accountId, req\.auth\.tenantId\)/);
  assert.match(selection, /if \(!stored\) return res\.status\(404\)/);
});
