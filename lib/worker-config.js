
export function getMissingWorkerEnvironment(env = process.env) {
  return [
    !env.DATABASE_URL && 'DATABASE_URL',
    !/^[a-f0-9]{64}$/i.test(env.TOKEN_ENCRYPTION_KEY || '') && 'TOKEN_ENCRYPTION_KEY',
    !env.AI_API_KEY && 'AI_API_KEY'
  ].filter(Boolean);
}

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

export function isRetryableAiError(error) {
  const status = Number(error?.providerStatus);
  if (!Number.isInteger(status) || status < 400 || status > 599) return true;
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export function getRetryDelaySeconds({ attempt = 1, providerStatus = null, retryAfter = null, nowMs = Date.now() } = {}) {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || !Number.isFinite(nowMs)) {
    throw new Error('Retry timing inputs are invalid.');
  }
  const isRateLimited = Number(providerStatus) === 429;
  const exponentialSeconds = isRateLimited
    ? Math.min(3600, 60 * (2 ** Math.max(attempt - 1, 0)))
    : Math.min(300, 5 * (2 ** Math.max(attempt - 1, 0)));
  const rateLimitFloor = isRateLimited ? 60 : 0;
  const header = String(retryAfter || '').trim();
  let providerSeconds = 0;
  if (/^\d+(?:\.\d+)?$/.test(header)) {
    providerSeconds = Number(header);
  } else if (header) {
    const retryAt = Date.parse(header);
    if (Number.isFinite(retryAt)) providerSeconds = Math.max(0, (retryAt - nowMs) / 1000);
  }
  return Math.ceil(Math.min(86400, Math.max(exponentialSeconds, rateLimitFloor, providerSeconds)));
}

export function getMissingEmailWorkerEnvironment(env = process.env) {
  return [
    !env.DATABASE_URL && 'DATABASE_URL',
    !/^[a-f0-9]{64}$/i.test(env.TOKEN_ENCRYPTION_KEY || '') && 'TOKEN_ENCRYPTION_KEY',
    !env.RESEND_API_KEY && 'RESEND_API_KEY',
    !env.EMAIL_FROM && 'EMAIL_FROM',
    !env.APP_ORIGIN && 'APP_ORIGIN'
  ].filter(Boolean);
}
