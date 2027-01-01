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

/** Validate the exact hash format accepted by the verifier. */
export function isValidAppOwnerPasswordHash(encodedHash) {
  if (typeof encodedHash !== 'string' || encodedHash.length > 512) return false;
  const parts = encodedHash.split('$');
  return parts.length === 6 &&
    parts[0] === 'scrypt' &&
    parts[1] === String(COST) &&
    parts[2] === String(BLOCK_SIZE) &&
    parts[3] === String(PARALLELIZATION) &&
    /^[a-f0-9]{32}$/i.test(parts[4]) &&
    /^[a-f0-9]{128}$/i.test(parts[5]);
}

/**
 * Small bounded per-process login limiter. Use the trusted Express client IP
 * after proxy trust has been configured; never use an arbitrary request header.
 */
export function createLoginAttemptLimiter({
  windowMs = 15 * 60 * 1000,
  maxAttempts = 8,
  maxEntries = 5000,
  now = Date.now
} = {}) {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1000 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 ||
      !Number.isSafeInteger(maxEntries) || maxEntries < 1 ||
      typeof now !== 'function') {
    throw new TypeError('Invalid login limiter configuration.');
  }

  const attempts = new Map();

  function prune(timestamp) {
    for (const [key, entry] of attempts) {
      if (timestamp - entry.startedAt >= windowMs) attempts.delete(key);
    }
    while (attempts.size >= maxEntries) {
      const oldest = attempts.keys().next().value;
      if (oldest === undefined) break;
      attempts.delete(oldest);
    }
  }

  function check(key) {
    const timestamp = now();
    const entry = attempts.get(String(key));
    if (!entry || timestamp - entry.startedAt >= windowMs) {
      if (!entry) prune(timestamp);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.count < maxAttempts) return { allowed: true, retryAfterSeconds: 0 };
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (timestamp - entry.startedAt)) / 1000))
    };
  }

  function recordFailure(key) {
    const timestamp = now();
    const normalizedKey = String(key);
    let entry = attempts.get(normalizedKey);
    if (!entry || timestamp - entry.startedAt >= windowMs) {
      prune(timestamp);
      entry = { startedAt: timestamp, count: 0 };
    }
    entry.count += 1;
    attempts.delete(normalizedKey);
    attempts.set(normalizedKey, entry);
    return check(normalizedKey);
  }

  // Reserve a login attempt synchronously before password hashing begins.
  // This prevents concurrent requests from all passing a check before any of
  // them records a failed attempt.
  function consumeAttempt(key) {
    const timestamp = now();
    const normalizedKey = String(key);
    let entry = attempts.get(normalizedKey);
    if (entry && timestamp - entry.startedAt < windowMs && entry.count >= maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (timestamp - entry.startedAt)) / 1000))
      };
    }
    if (!entry || timestamp - entry.startedAt >= windowMs) {
      prune(timestamp);
      entry = { startedAt: timestamp, count: 0 };
    }
    entry.count += 1;
    attempts.delete(normalizedKey);
    attempts.set(normalizedKey, entry);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  return {
    check,
    recordFailure,
    consumeAttempt,
    reset(key) {
      attempts.delete(String(key));
    }
  };
}

/**
 * Express middleware factory kept separate so authorization behavior can be
 * tested without starting the web server or touching a real session store.
 */
export function createRequireOwnerAuth({ enabled = true } = {}) {
  return function requireOwnerAuth(req, res, next) {
    if (!enabled || req.session?.ownerAuthenticated === true) return next();
    return res.status(401).json({
      ok: false,
      code: 'OWNER_AUTH_REQUIRED',
      error: 'DM Pilot owner login required.'
    });
  };
}

/**
 * Rotate the session ID during the Meta OAuth callback without dropping the
 * already-authenticated DM Pilot owner identity.
 */
export async function regenerateSessionPreservingOwnerAuth(req) {
  const ownerAuthenticated = req.session?.ownerAuthenticated === true;
  const customerUserId = req.session?.customerUserId || null;\n  const tenantId = req.session?.tenantId || null;\n  const customerEmail = req.session?.customerEmail || null;
  const sessionVersion = req.session?.sessionVersion ?? null;
  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => error ? reject(error) : resolve());
  });
  if (ownerAuthenticated) req.session.ownerAuthenticated = true;\n  if (customerUserId) {\n    req.session.customerUserId = customerUserId;\n    req.session.tenantId = tenantId;\n    req.session.customerEmail = customerEmail;
    req.session.sessionVersion = sessionVersion;\n  }
}
