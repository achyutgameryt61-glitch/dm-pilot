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
