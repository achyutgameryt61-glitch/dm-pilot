import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { getPool, closePool } from '../lib/account-store.js';

try {
  const sql = await readFile(new URL('../db/migrations/001_initial.sql', import.meta.url), 'utf8');
  await getPool().query(sql);
  console.log('DM Pilot database schema is up to date.');
} catch (error) {
  console.error('Database migration failed:', error.message);
  process.exitCode = 1;
} finally {
  await closePool();
}
