import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStagingEnvironment } from '../lib/staging-config.js';

function validStagingEnvironment() {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://staging_user:staging_password@staging-db.example:5432/dm_pilot_stage?sslmode=require',
    DATABASE_SSL_REJECT_UNAUTHORIZED: 'true',
    SESSION_SECRET: 's'.repeat(48),
    TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    APP_ORIGIN: 'https://dm-pilot-staging.example',
    INSTAGRAM_REDIRECT_URI: 'https://dm-pilot-staging.example/auth/meta/callback',
    INSTAGRAM_APP_ID: 'staging-app-id',
    INSTAGRAM_APP_SECRET: 'staging-app-secret-value',
    META_VERIFY_TOKEN: 'm'.repeat(40),
    LEGACY_OWNER_LOGIN: 'false',
    RESEND_API_KEY: 'resend-staging-secret',
    EMAIL_FROM: 'DM Pilot Staging <verified@example.test>'
  };
}

test('accepts a correctly isolated tenant-staging configuration', () => {
  const result = validateStagingEnvironment(validStagingEnvironment());
  assert.deepEqual(result.errors, []);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /AI_API_KEY is absent/);
});

test('warns clearly when staging will start the AI worker', () => {
  const env = validStagingEnvironment();
  env.AI_API_KEY = 'ci-only-ai-key';
  const result = validateStagingEnvironment(env);
  assert.deepEqual(result.errors, []);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /npm start will launch the AI worker/);
  assert.doesNotMatch(result.warnings[0], /ci-only-ai-key/);
});

test('requires production mode, PostgreSQL storage, and verified TLS', () => {
  const env = validStagingEnvironment();
  env.NODE_ENV = 'development';
  env.DATABASE_URL = 'https://not-a-database.example';
  const result = validateStagingEnvironment(env);
  assert.ok(result.errors.some((message) => message.includes('NODE_ENV')));
  assert.ok(result.errors.some((message) => message.includes('DATABASE_URL')));
});

test('rejects PostgreSQL URLs or settings that disable TLS verification', () => {
  for (const change of [
    (env) => { env.DATABASE_URL = 'postgresql://u:p@db.example:5432/stage?sslmode=disable'; },
    (env) => { env.DATABASE_SSL = 'disable'; },
    (env) => { env.DATABASE_SSL_REJECT_UNAUTHORIZED = 'false'; }
  ]) {
    const env = validStagingEnvironment();
    change(env);
    assert.ok(validateStagingEnvironment(env).errors.some((message) => /TLS|certificate verification/.test(message)));
  }
});

test('requires strong session and token-encryption keys', () => {
  const env = validStagingEnvironment();
  env.SESSION_SECRET = 'too-short';
  env.TOKEN_ENCRYPTION_KEY = 'not-a-key';
  const result = validateStagingEnvironment(env);
  assert.ok(result.errors.some((message) => message.includes('SESSION_SECRET')));
  assert.ok(result.errors.some((message) => message.includes('TOKEN_ENCRYPTION_KEY')));
});

test('rejects the existing single-owner production origin and mismatched OAuth callback', () => {
  const env = validStagingEnvironment();
  env.APP_ORIGIN = 'https://dm-pilot-wlb4.onrender.com';
  env.APP_ORIGIN = 'https://dm-pilot-wlb4.onrender.com/';
  env.INSTAGRAM_REDIRECT_URI = 'https://dm-pilot-wlb4.onrender.com/auth/meta/callback';
  assert.ok(validateStagingEnvironment(env).errors.some((message) => message.includes('existing single-owner production service')));

  const trailingDot = validStagingEnvironment();
  trailingDot.APP_ORIGIN = 'https://dm-pilot-wlb4.onrender.com./';
  trailingDot.INSTAGRAM_REDIRECT_URI = 'https://dm-pilot-wlb4.onrender.com./auth/meta/callback';
  assert.ok(validateStagingEnvironment(trailingDot).errors.some((message) => message.includes('existing single-owner production service')));

  const other = validStagingEnvironment();
  other.INSTAGRAM_REDIRECT_URI = 'https://wrong.example/auth/meta/callback';
  assert.ok(validateStagingEnvironment(other).errors.some((message) => message.includes('INSTAGRAM_REDIRECT_URI')));
});

test('requires Meta connection details and disabled legacy owner login', () => {
  const env = validStagingEnvironment();
  env.INSTAGRAM_APP_ID = '';
  env.INSTAGRAM_APP_SECRET = '';
  env.META_VERIFY_TOKEN = 'short';
  env.LEGACY_OWNER_LOGIN = 'true';
  const result = validateStagingEnvironment(env);
  assert.ok(result.errors.some((message) => message.includes('INSTAGRAM_APP_ID')));
  assert.ok(result.errors.some((message) => message.includes('INSTAGRAM_APP_SECRET')));
  assert.ok(result.errors.some((message) => message.includes('META_VERIFY_TOKEN')));
  assert.ok(result.errors.some((message) => message.includes('LEGACY_OWNER_LOGIN')));
});

test('requires verified email delivery configuration for tester onboarding', () => {
  const env = validStagingEnvironment();
  env.RESEND_API_KEY = '';
  env.EMAIL_FROM = 'bad\r\nsender';
  const result = validateStagingEnvironment(env);
  assert.ok(result.errors.some((message) => message.includes('RESEND_API_KEY')));
  assert.ok(result.errors.some((message) => message.includes('EMAIL_FROM')));
});

test('never echoes configured secret values in diagnostics', () => {
  const env = validStagingEnvironment();
  env.SESSION_SECRET = 'private-session-secret-do-not-print';
  env.INSTAGRAM_APP_SECRET = 'private-meta-app-secret-do-not-print';
  env.RESEND_API_KEY = 'private-resend-key-do-not-print';
  env.TOKEN_ENCRYPTION_KEY = 'invalid-secret';
  const output = JSON.stringify(validateStagingEnvironment(env));
  assert.doesNotMatch(output, /private-session-secret-do-not-print|private-meta-app-secret-do-not-print|private-resend-key-do-not-print/);
});
