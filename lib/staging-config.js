import { isValidAppOrigin, isValidMetaRedirectUri } from './request-security.js';

const LIVE_PRODUCTION_HOSTS = new Set([
  'dm-pilot-wlb4.onrender.com'
]);

/**
 * Validate a fresh, isolated DM Pilot tenant-staging environment.
 * Diagnostics intentionally contain setting names only, never their values.
 */
export function validateStagingEnvironment(env = process.env) {
  const errors = [];
  const warnings = [];

  if (env.NODE_ENV !== 'production') {
    errors.push('NODE_ENV must be production.');
  }

  if (!env.DATABASE_URL) {
    errors.push('DATABASE_URL is required.');
  } else {
    try {
      const databaseUrl = new URL(env.DATABASE_URL);
      if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
          !databaseUrl.hostname ||
          databaseUrl.pathname.length < 2) {
        errors.push('DATABASE_URL must be a PostgreSQL connection URL.');
      }
      if (['disable', 'no-verify'].includes(databaseUrl.searchParams.get('sslmode'))) {
        errors.push('DATABASE_URL must not disable PostgreSQL TLS verification.');
      }
    } catch {
      errors.push('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }
  }

  if (env.DATABASE_SSL === 'disable' || env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false') {
    errors.push('PostgreSQL TLS and certificate verification must remain enabled.');
  }

  if (!env.SESSION_SECRET || Buffer.byteLength(env.SESSION_SECRET, 'utf8') < 32) {
    errors.push('SESSION_SECRET must contain at least 32 bytes.');
  }

  if (!/^[a-f0-9]{64}$/i.test(env.TOKEN_ENCRYPTION_KEY || '')) {
    errors.push('TOKEN_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  }

  const appOriginIsValid = isValidAppOrigin(env.APP_ORIGIN, { requireHttps: true });
  if (!appOriginIsValid) {
    errors.push('APP_ORIGIN must be an exact HTTPS origin with no path.');
  } else if (LIVE_PRODUCTION_HOSTS.has(new URL(env.APP_ORIGIN).hostname.toLowerCase().replace(/\\.$/, ''))) {
    errors.push('APP_ORIGIN must not point to the existing single-owner production service.');
  }

  if (!isValidMetaRedirectUri(env.INSTAGRAM_REDIRECT_URI, env.APP_ORIGIN)) {
    errors.push('INSTAGRAM_REDIRECT_URI must exactly equal APP_ORIGIN/auth/meta/callback.');
  }

  for (const key of ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET']) {
    if (typeof env[key] !== 'string' || !env[key].trim()) {
      errors.push(key + ' is required.');
    }
  }

  if (typeof env.META_VERIFY_TOKEN !== 'string' || env.META_VERIFY_TOKEN.length < 32) {
    errors.push('META_VERIFY_TOKEN must contain at least 32 characters.');
  }

  if (env.LEGACY_OWNER_LOGIN !== 'false') {
    errors.push('LEGACY_OWNER_LOGIN must be exactly false for fresh tenant staging.');
  }

  if (typeof env.RESEND_API_KEY !== 'string' || !env.RESEND_API_KEY.trim()) {
    errors.push('RESEND_API_KEY is required for tester email verification and recovery.');
  }

  if (typeof env.EMAIL_FROM !== 'string' || !env.EMAIL_FROM.trim() || /[\r\n]/.test(env.EMAIL_FROM)) {
    errors.push('EMAIL_FROM must contain a valid single-line verified sender.');
  }

  if (!env.AI_API_KEY) {
    warnings.push('AI_API_KEY is absent; the AI worker will remain disabled until a supervised test.');
  } else {
    warnings.push('AI_API_KEY is present; npm start will launch the AI worker. Keep automation disabled except during a supervised test on a dedicated Instagram test account.');
  }

  return { errors, warnings };
}
