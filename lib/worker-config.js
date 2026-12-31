export function readBoundedInteger(value, { fallback, min, max, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function isRecoverySweepDue(now, lastRunAt, intervalMs = 60_000) {
  if (![now, lastRunAt, intervalMs].every(Number.isFinite) || intervalMs <= 0) {
    throw new Error('Recovery sweep timing values must be finite and the interval must be positive.');
  }
  return lastRunAt === 0 || now - lastRunAt >= intervalMs;
}

export function isTokenExpired(expiresAt, now = Date.now()) {
  if (!Number.isFinite(now)) throw new Error('Token expiry check requires a finite current time.');
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return false;
  const expiry = new Date(expiresAt).getTime();
  // Invalid expiry data fails closed rather than risking a request with an
  // unusable credential.
  return !Number.isFinite(expiry) || expiry <= now;
}
