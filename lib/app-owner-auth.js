import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const COST = 32768;
const BLOCK_SIZE = 8;
const PARALLELIZATION = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const MAX_MEMORY = 64 * 1024 * 1024;

function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 1024;
}

/**
 * Create a portable scrypt password hash for a single-installation owner.
 * Store only the returned hash in the hosting environment, never the password.
 */
export async function createAppOwnerPasswordHash(password) {
  if (!validPassword(password)) {
    throw new TypeError('Owner password must contain 12 to 1024 characters.');
  }

  const salt = randomBytes(SALT_BYTES);
  const derived = await scrypt(password, salt, KEY_BYTES, {
    N: COST,
    r: BLOCK_SIZE,
    p: PARALLELIZATION,
    maxmem: MAX_MEMORY
  });

  return [
    'scrypt',
    COST,
    BLOCK_SIZE,
    PARALLELIZATION,
    salt.toString('hex'),
    derived.toString('hex')
  ].join('$');
}

/**
 * Verify only hashes using the fixed parameters generated above. Rejecting
 * arbitrary parameters prevents attacker-controlled scrypt resource usage.
 */
export async function verifyAppOwnerPassword(password, encodedHash) {
  if (!validPassword(password) || typeof encodedHash !== 'string' || encodedHash.length > 512) {
    return false;
  }

  const parts = encodedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [algorithm, cost, blockSize, parallelization, saltHex, keyHex] = parts;
  if (
    algorithm !== 'scrypt' ||
    cost !== String(COST) ||
    blockSize !== String(BLOCK_SIZE) ||
    parallelization !== String(PARALLELIZATION) ||
    !/^[a-f0-9]{32}$/i.test(saltHex) ||
    !/^[a-f0-9]{128}$/i.test(keyHex)
  ) return false;

  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), KEY_BYTES, {
    N: COST,
    r: BLOCK_SIZE,
    p: PARALLELIZATION,
    maxmem: MAX_MEMORY
  });

  return timingSafeEqual(actual, expected);
}
