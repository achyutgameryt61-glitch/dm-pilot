import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from '../lib/account-store.js';

const migrationsDir = fileURLToPath(new URL('../db/migrations/', import.meta.url));
const MIGRATION_LOCK_ID = 741920260;

let client;
let lockAcquired = false;

try {
  const pool = getPool();
  client = await pool.connect();
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
  lockAcquired = true;

  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  const files = (await readdir(migrationsDir))
    .filter((name) => /^\\d+_[a-z0-9_-]+\\.sql$/i.test(name))
    .sort();

  for (const filename of files) {
    const alreadyApplied = await client.query(
      'SELECT 1 FROM schema_migrations WHERE filename = $1',
      [filename]
    );
    if (alreadyApplied.rowCount) continue;

    const sql = await readFile(join(migrationsDir, filename), 'utf8');
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
        [filename]
      );
      await client.query('COMMIT');
      console.log(`Applied migration: ${filename}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  console.log('DM Pilot database schema is up to date.');
} catch (error) {
  console.error('Database migration failed:', error.message);
  process.exitCode = 1;
} finally {
  if (client) {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
      } catch (error) {
        console.error('Could not release migration lock cleanly:', error.message);
      }
    }
    client.release();
  }
  await closePool();
}
