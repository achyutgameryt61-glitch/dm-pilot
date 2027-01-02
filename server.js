import 'dotenv/config';
import { createHash, randomBytes } from 'node:crypto';
import { isValidAppOwnerPasswordHash, verifyAppOwnerPassword, regenerateSessionPreservingOwnerAuth } from './lib/app-owner-auth.js';
import express from 'express';
import session from 'express-session';
import { RateLimiterMemory, RateLimiterPostgres } from 'rate-limiter-flexible';
import connectPgSimple from 'connect-pg-simple';
import { verifyMetaSignature } from './lib/webhook-security.js';
import { getVerifiedWebhookChallenge } from './lib/meta-webhook-verification.js';
import { isSameOriginRequest, isValidAppOrigin, isValidMetaRedirectUri, isValidOAuthState, requireMetaAuthorizationCode } from './lib/request-security.js';
import { getOrCreateCsrfToken, isValidCsrfToken } from './lib/csrf-protection.js';
import { validateMetaGraphVersion } from './lib/meta-graph.js';
import { extractIncomingMessages } from './lib/webhook-events.js';
import { buildAutomationReadiness } from './lib/automation-readiness.js';
import { applySecurityHeaders } from './lib/security-headers.js';
import { checkDatabaseReadiness } from './lib/runtime-health.js';
import { isValidInboxCursor, buildInboxPage } from './lib/inbox-pagination.js';
import { buildUnifiedLoginUrl, exchangeUnifiedLoginCode, listAssignedInstagramAccounts } from './lib/meta-unified-login.js';
import { generateInstagramReply } from './lib/ai-reply.js';
import { isWithinInstagramReplyWindow, sendInstagramTextMessage } from './lib/instagram-send.js';
import { subscribeInstagramAccountToMessages } from './lib/meta-webhooks.js';
import { getPool, enqueueIncomingInstagramMessage, failWebhookMessageSend, completeWebhookMessage, getWorkerHeartbeat } from './lib/account-store.js';
import { verifyCustomerEmail, authenticateCustomer, getCustomerSessionIdentity, resetCustomerPassword, consumeCustomerAuthRateLimit } from './lib/customer-accounts.js';
import { normalizeCustomerEmail, validateCustomerPassword } from './lib/customer-auth.js';
import { enqueueCustomerEmailRequest } from './lib/customer-email-requests.js';
import { isCustomerEmailDeliveryConfigured } from './lib/customer-email.js';
import { listTenantInstagramAccounts, getTenantInstagramAccount, saveTenantInstagramAccount, deactivateTenantInstagramAccount, getTenantAccountSettings, saveTenantAccountSettings, getTenantAccountAnalytics, getTenantInboxMessages, reserveTenantTestReply, canSendTenantTestReply, getTenantAccountAutomationProof } from './lib/tenant-account-store.js';

const app = express();
const port = process.env.PORT || 3000;
// HTTPS app origins are treated as production even if the host omits NODE_ENV.
const isProduction = process.env.NODE_ENV === 'production' || /^https:\/\//i.test(process.env.APP_ORIGIN || '');
validateMetaGraphVersion(process.env.META_GRAPH_VERSION || 'v27.0');

if (isProduction && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be set in production; in-memory sessions and storage are not production-safe.');
}
if (isProduction && Buffer.byteLength(process.env.SESSION_SECRET || '', 'utf8') < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 bytes in production so sessions and distributed authentication limits remain stable across restarts.');
}
if (isProduction && !isValidAppOrigin(process.env.APP_ORIGIN, { requireHttps: true })) {
  throw new Error('APP_ORIGIN must be a valid HTTPS origin in production.');
}
if (isProduction && !isValidMetaRedirectUri(process.env.META_REDIRECT_URI, process.env.APP_ORIGIN)) {
  throw new Error('META_REDIRECT_URI must exactly match APP_ORIGIN/auth/meta/callback in production.');
}
if (isProduction && !/^[a-f0-9]{64}$/i.test(process.env.TOKEN_ENCRYPTION_KEY || '')) {
  throw new Error('TOKEN_ENCRYPTION_KEY must be a 64-character hexadecimal key in production.');
}
if (isProduction && process.env.LEGACY_OWNER_LOGIN === 'true' && !isValidAppOwnerPasswordHash(process.env.APP_OWNER_PASSWORD_HASH || '')) {
  throw new Error('APP_OWNER_PASSWORD_HASH must be a valid DM Pilot scrypt password hash when legacy owner login is enabled.');
}
app.set('trust proxy', 1);
app.use((req, res, next) => {
  applySecurityHeaders(res, { production: isProduction });
  next();
});
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
const PgSession = connectPgSimple(session);
const sessionStore = process.env.DATABASE_URL
  ? new PgSession({
      pool: getPool(),
      tableName: 'user_sessions',
      createTableIfMissing: true,
      pruneSessionInterval: 15 * 60
    })
  : undefined;

// Express session establishes the server-side identity cookie. Browser
// mutation routes below validate the exact APP_ORIGIN before changing state;
// the OAuth callback is GET-only and validates a session-bound one-time state;
// Meta webhook POSTs use the provider HMAC signature instead. Keep the session
// cookie HttpOnly, SameSite=Lax, and Secure in production.
app.use(session({
  ...(sessionStore ? { store: sessionStore } : {}),
  name: 'dm_pilot.sid',
  secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    maxAge: 12 * 60 * 60 * 1000
  }
}));
app.use(csrfTokenProtection);
app.use(express.static('public'));

// A shared per-IP request budget protects every customer API and Meta OAuth
// route before its handler can perform database, authorization, or provider
// work. In production the counter is PostgreSQL-backed and shared across
// service instances; the in-memory fallback is only for local runs without a DB.
// Existing narrower customer-auth and AI-action limits remain in force.
const testHttpLimitPoints = process.env.NODE_ENV === 'test'
  ? Number.parseInt(process.env.DM_PILOT_TEST_HTTP_RATE_LIMIT_POINTS || '240', 10)
  : 240;
const httpRateLimitPoints = Number.isSafeInteger(testHttpLimitPoints) &&
  testHttpLimitPoints >= 1 && testHttpLimitPoints <= 1000
  ? testHttpLimitPoints
  : 240;
let httpRateLimiter;
let httpRateLimiterReady = Promise.resolve(null);
if (process.env.DATABASE_URL) {
  httpRateLimiterReady = new Promise((resolve) => {
    httpRateLimiter = new RateLimiterPostgres({
      storeClient: getPool(),
      points: httpRateLimitPoints,
      duration: 60,
      keyPrefix: 'dm_pilot_http_requests',
      tableName: 'dm_pilot_http_rate_limits'
    }, (error) => resolve(error || null));
  });
} else {
  httpRateLimiter = new RateLimiterMemory({
    points: httpRateLimitPoints,
    duration: 60
  });
}

async function limitHttpRequests(req, res, next) {
  // Mount-level protection sets this flag before the route handler. It lets
  // high-risk routes also declare the middleware explicitly for static
  // analysis without consuming two points for one HTTP request.
  if (req.dmPilotHttpRateLimited === true) return next();
  try {
    const setupError = await httpRateLimiterReady;
    if (setupError) throw setupError;
    await httpRateLimiter.consume(req.ip || 'unknown');
    req.dmPilotHttpRateLimited = true;
    return next();
  } catch (result) {
    if (result instanceof Error) {
      console.error('Shared HTTP rate limiter unavailable:', result.message);
      return res.status(503).json({ ok: false, error: 'Request throttling is temporarily unavailable.' });
    }
    const retryAfterSeconds = Math.max(1, Math.ceil(Number(result?.msBeforeNext || 0) / 1000));
    res.set('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({ ok: false, error: 'Too many requests. Please wait before trying again.' });
  }
}

app.use('/api', limitHttpRequests);
app.use('/auth', limitHttpRequests);

const required = [
  'META_APP_ID', 'META_APP_SECRET', 'META_CONFIG_ID',
  'META_REDIRECT_URI', 'META_VERIFY_TOKEN', 'APP_ORIGIN',
  'DATABASE_URL', 'TOKEN_ENCRYPTION_KEY'
];
function configMissing() {
  return required.filter((key) => !process.env[key]);
}
function validWebhookSignature(req) {
  return verifyMetaSignature(req.rawBody, req.get('x-hub-signature-256'), process.env.META_APP_SECRET);
}
function requireSameOrigin(req, res, next) {
  const expectedOrigin = process.env.APP_ORIGIN;
  if (!isSameOriginRequest({
    origin: req.get('origin'),
    secFetchSite: req.get('sec-fetch-site'),
    expectedOrigin
  })) return res.status(403).json({ ok: false, error: 'Cross-origin request blocked.' });
  next();
}

function csrfTokenProtection(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }

  // Meta webhook deliveries use their own HMAC-SHA256 request signature.
  // No other state-changing route is exempt from the synchronizer token.
  if (req.method === 'POST' && req.path === '/webhook') return next();

  if (!isValidCsrfToken(req.session?.csrfToken, req.get('x-csrf-token'))) {
    return res.status(403).json({
      ok: false,
      code: 'CSRF_TOKEN_INVALID',
      error: 'A valid security token is required. Refresh the page and try again.'
    });
  }
  return next();
}

app.get('/api/csrf-token', requireSameOrigin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json({ csrfToken: getOrCreateCsrfToken(req.session) });
});

const ownerPasswordHash = process.env.LEGACY_OWNER_LOGIN === 'false' ? '' : (process.env.APP_OWNER_PASSWORD_HASH || '');

// Keep the narrow AI-action budget shared across web-service instances. The
// broader HTTP limiter protects every API request; this six-per-minute bucket
// specifically protects expensive AI test/reply operations per IP, workspace,
// and Instagram account.
let aiActionRateLimiter;
let aiActionRateLimiterReady = Promise.resolve(null);
if (process.env.DATABASE_URL) {
  aiActionRateLimiterReady = new Promise((resolve) => {
    aiActionRateLimiter = new RateLimiterPostgres({
      storeClient: getPool(),
      points: 6,
      duration: 60,
      keyPrefix: 'dm_pilot_ai_action_requests',
      tableName: 'dm_pilot_ai_action_rate_limits'
    }, (error) => resolve(error || null));
  });
} else {
  aiActionRateLimiter = new RateLimiterMemory({ points: 6, duration: 60 });
}

async function limitAiActions(req, res, next) {
  const key = `${req.ip || 'unknown'}:${req.auth?.tenantId || 'unknown'}:${req.session.igAccountId || 'unselected'}`;
  try {
    const setupError = await aiActionRateLimiterReady;
    if (setupError) throw setupError;
    await aiActionRateLimiter.consume(key);
    return next();
  } catch (result) {
    if (result instanceof Error) {
      console.error('Shared AI-action rate limiter unavailable:', result.message);
      return res.status(503).json({ ok: false, error: 'AI request throttling is temporarily unavailable.' });
    }
    const retryAfterSeconds = Math.max(1, Math.ceil(Number(result?.msBeforeNext || 0) / 1000));
    res.set('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({ ok: false, error: 'Too many AI actions. Please wait before trying again.' });
  }
}

async function requireWorkspaceAuth(req, res, next) {
  res.set('Cache-Control', 'no-store');
  try {
    if (req.session.customerUserId) {
      const identity = await getCustomerSessionIdentity(req.session.customerUserId);
      if (!identity || String(req.session.tenantId) !== identity.tenantId || Number(req.session.sessionVersion) !== identity.sessionVersion) {
        req.session.destroy(() => {});
        res.clearCookie('dm_pilot.sid');
        return res.status(401).json({ ok: false, code: 'CUSTOMER_LOGIN_REQUIRED', error: 'Please sign in again.' });
      }
      req.auth = identity;
      return next();
    }
    if (ownerPasswordHash && req.session.ownerAuthenticated === true) {
      const legacy = await getPool().query("SELECT id FROM tenants WHERE name = 'Legacy owner workspace' AND status = 'active' ORDER BY id LIMIT 1");
      if (!legacy.rowCount) return res.status(403).json({ ok: false, error: 'Private workspace is unavailable.' });
      req.auth = { userId: null, tenantId: String(legacy.rows[0].id), legacyOwner: true };
      return next();
    }
    return res.status(401).json({ ok: false, code: 'CUSTOMER_LOGIN_REQUIRED', error: 'DM Pilot login required.' });
  } catch (error) {
    console.error('Workspace authorization failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not verify your private workspace.' });
  }
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((error) => error ? reject(error) : resolve());
  });
}

app.get('/health/live', (req, res) => {
  res.status(200).json({ ok: true, status: 'alive' });
});

app.get('/health/ready', async (req, res) => {
  let readiness;
  try {
    readiness = await checkDatabaseReadiness(getPool());
  } catch {
    readiness = { ready: false, reason: 'database_not_configured' };
  }
  return res.status(readiness.ready ? 200 : 503).json({
    ok: readiness.ready,
    status: readiness.ready ? 'ready' : 'not_ready',
    checks: { database: readiness.ready ? 'available' : readiness.reason }
  });
});

app.get('/api/customer/status', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!req.session.customerUserId) return res.json({ authenticated: false });
  const identity = await getCustomerSessionIdentity(req.session.customerUserId).catch(() => null);
  if (!identity || identity.tenantId !== String(req.session.tenantId) || identity.sessionVersion !== Number(req.session.sessionVersion)) return res.json({ authenticated: false });
  return res.json({ authenticated: true, email: identity.email });
});
app.post('/api/customer/register', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isCustomerEmailDeliveryConfigured()) return res.status(503).json({ ok: false, error: 'Customer account registration is temporarily unavailable.' });
  let attempt;
  try { attempt = await consumeCustomerAuthRateLimit({ scope: 'register', clientKey: req.ip || 'unknown', maxAttempts: 5 }); }
  catch (error) { console.error('Customer registration rate limiter unavailable:', error.message); return res.status(503).json({ ok: false, error: 'Registration is temporarily unavailable.' }); }
  if (!attempt.allowed) { res.set('Retry-After', String(attempt.retryAfterSeconds)); return res.status(429).json({ ok: false, error: 'Too many attempts. Please wait before trying again.' }); }

  // Validate input synchronously. Store an encrypted request command before
  // returning the same generic acknowledgement for every valid email; this
  // path never checks whether a customer account already exists.
  const normalizedEmail = normalizeCustomerEmail(req.body?.email);
  if (!normalizedEmail) return res.status(400).json({ ok: false, error: 'Enter a valid email address.' });
  if (!validateCustomerPassword(req.body?.password)) {
    return res.status(400).json({ ok: false, error: 'Password must be at least 12 characters.' });
  }

  // Persist the encrypted command before acknowledging it. This does not
  // look up the address, so registered and unregistered addresses follow the
  // same request path and process restarts cannot lose accepted registrations.
  try {
    await enqueueCustomerEmailRequest({
      purpose: 'register',
      email: normalizedEmail,
      password: req.body.password,
      workspaceName: req.body?.workspaceName
    });
  } catch (error) {
    console.error('Customer registration request could not be stored:', error.message);
    return res.status(503).json({ ok: false, error: 'Registration is temporarily unavailable. Please try again.' });
  }
  return res.status(202).json({ ok: true, message: 'If this email can be registered, a verification link will be sent.' });
});
app.post('/api/customer/claim-legacy', requireSameOrigin, limitHttpRequests, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isCustomerEmailDeliveryConfigured()) return res.status(503).json({ ok: false, error: 'Personal login setup is temporarily unavailable.' });
  if (!ownerPasswordHash || req.session.ownerAuthenticated !== true) {
    return res.status(403).json({ ok: false, error: 'Sign in with the existing installation owner login before claiming this workspace.' });
  }
  let attempt;
  try { attempt = await consumeCustomerAuthRateLimit({ scope: 'register', clientKey: req.ip || 'unknown', maxAttempts: 5 }); }
  catch (error) { console.error('Legacy workspace claim rate limiter unavailable:', error.message); return res.status(503).json({ ok: false, error: 'Workspace linking is temporarily unavailable.' }); }
  if (!attempt.allowed) { res.set('Retry-After', String(attempt.retryAfterSeconds)); return res.status(429).json({ ok: false, error: 'Too many attempts. Please wait before trying again.' }); }

  const normalizedEmail = normalizeCustomerEmail(req.body?.email);
  if (!normalizedEmail) return res.status(400).json({ ok: false, error: 'Enter a valid email address.' });
  if (!validateCustomerPassword(req.body?.password)) {
    return res.status(400).json({ ok: false, error: 'Password must be at least 12 characters.' });
  }

  let legacy;
  try {
    legacy = await getPool().query(
      "SELECT id FROM tenants WHERE name = 'Legacy owner workspace' AND status = 'active' ORDER BY id LIMIT 1"
    );
  } catch (error) {
    console.error('Legacy workspace lookup failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not link the private workspace right now.' });
  }
  if (!legacy.rowCount) return res.status(404).json({ ok: false, error: 'The existing private workspace was not found.' });

  // Store the encrypted claim command before acknowledging it. The worker
  // performs the customer-email lookup after this generic response.
  try {
    await enqueueCustomerEmailRequest({
      purpose: 'legacy_claim',
      email: normalizedEmail,
      password: req.body.password,
      claimLegacyTenantId: String(legacy.rows[0].id)
    });
  } catch (error) {
    console.error('Legacy workspace claim request could not be stored:', error.message);
    return res.status(503).json({ ok: false, error: 'Workspace linking is temporarily unavailable. Please try again.' });
  }
  return res.status(202).json({
    ok: true,
    message: 'If this email can be linked, a verification link will be sent. Verify it, then sign in with your personal customer login.'
  });
});

app.post('/api/customer/verify-email', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let attempt;
  try { attempt = await consumeCustomerAuthRateLimit({ scope: 'verify_email', clientKey: req.ip || 'unknown', maxAttempts: 10 }); }
  catch (error) { console.error('Email verification rate limiter unavailable:', error.message); return res.status(503).json({ ok: false, error: 'Email verification is temporarily unavailable.' }); }
  if (!attempt.allowed) return res.status(429).json({ ok: false, error: 'Too many verification attempts. Please wait and try again.' });
  try {
    const verified = await verifyCustomerEmail(req.body?.token);
    return verified ? res.json({ ok: true, message: 'Email verified. You can now sign in.' }) : res.status(400).json({ ok: false, error: 'This verification link is invalid, expired, or already used.' });
  } catch (error) { console.error('Customer email verification failed:', error.message); return res.status(503).json({ ok: false, error: 'Could not verify this email right now.' }); }
});
app.post('/api/customer/verification/resend', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const genericResponse = {
    ok: true,
    message: 'If the account is awaiting verification, a new link will be sent.'
  };
  if (!isCustomerEmailDeliveryConfigured()) {
    return res.status(503).json({ ok: false, error: 'Email verification is temporarily unavailable.' });
  }
  const normalizedEmail = normalizeCustomerEmail(req.body?.email);
  const emailKey = createHash('sha256')
    .update(normalizedEmail || 'invalid-customer-email')
    .digest('hex');
  let ipLimit;
  try {
    ipLimit = await consumeCustomerAuthRateLimit({
      scope: 'verify_email',
      clientKey: `resend-ip:${req.ip || 'unknown'}`,
      maxAttempts: 10
    });
  } catch (error) {
    console.error('Verification resend rate limiter unavailable:', error.message);
    return res.status(503).json({ ok: false, error: 'Email verification is temporarily unavailable.' });
  }
  if (!ipLimit.allowed) return res.status(202).json(genericResponse);
  let emailLimit;
  try {
    emailLimit = await consumeCustomerAuthRateLimit({
      scope: 'verify_email',
      clientKey: `resend-email:${emailKey}`,
      maxAttempts: 3
    });
  } catch (error) {
    console.error('Verification resend email limiter unavailable:', error.message);
    return res.status(503).json({ ok: false, error: 'Email verification is temporarily unavailable.' });
  }
  if (!emailLimit.allowed) return res.status(202).json(genericResponse);
  // Persist the same encrypted intake command for known and unknown
  // addresses; the worker performs the lookup after the generic response.
  if (normalizedEmail) {
    try {
      await enqueueCustomerEmailRequest({
        purpose: 'verification_resend',
        email: normalizedEmail
      });
    } catch (error) {
      console.error('Customer verification resend request could not be stored:', error.message);
      return res.status(503).json({ ok: false, error: 'Email verification is temporarily unavailable. Please try again.' });
    }
  }
  return res.status(202).json(genericResponse);
});
app.post('/api/customer/login', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let attempt;
  try { attempt = await consumeCustomerAuthRateLimit({ scope: 'login', clientKey: req.ip || 'unknown', maxAttempts: 10 }); }
  catch (error) { console.error('Customer login rate limiter unavailable:', error.message); return res.status(503).json({ ok: false, error: 'Login is temporarily unavailable.' }); }
  if (!attempt.allowed) { res.set('Retry-After', String(attempt.retryAfterSeconds)); return res.status(429).json({ ok: false, error: 'Too many login attempts. Please wait before trying again.' }); }
  try {
    const identity = await authenticateCustomer({ email: req.body?.email, password: req.body?.password });
    if (!identity) return res.status(401).json({ ok: false, error: 'Email or password is incorrect, or email verification is still required.' });
    await new Promise((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
    req.session.customerUserId = identity.userId; req.session.tenantId = identity.tenantId; req.session.customerEmail = identity.email; req.session.sessionVersion = identity.sessionVersion;
    req.session.igAccountId = null; req.session.igUsername = null; req.session.igAccounts = [];
    await saveSession(req);
    return res.json({ ok: true, authenticated: true, email: identity.email });
  } catch (error) { console.error('Customer login failed:', error.message); return res.status(503).json({ ok: false, error: 'Login is temporarily unavailable.' }); }
});
app.post('/api/customer/logout', requireSameOrigin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  req.session.destroy((error) => { if (error) return res.status(500).json({ ok: false, error: 'Could not end your session.' }); res.clearCookie('dm_pilot.sid'); return res.json({ ok: true }); });
});
app.post('/api/customer/password-reset/request', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isCustomerEmailDeliveryConfigured()) return res.json({ ok: true, message: 'If the account exists, a password reset link will be sent.' });
  const normalizedEmail = normalizeCustomerEmail(req.body?.email);
  const emailKey = createHash('sha256')
    .update(normalizedEmail || 'invalid-customer-email')
    .digest('hex');
  let ipLimit;
  try {
    ipLimit = await consumeCustomerAuthRateLimit({
      scope: 'password_reset',
      clientKey: `request-ip:${req.ip || 'unknown'}`,
      maxAttempts: 5
    });
  } catch (error) {
    console.error('Password reset rate limiter unavailable:', error.message);
    return res.json({ ok: true, message: 'If the account exists, a password reset link will be sent.' });
  }
  if (!ipLimit.allowed) {
    res.set('Retry-After', String(ipLimit.retryAfterSeconds));
    return res.json({ ok: true, message: 'If the account exists, a password reset link will be sent.' });
  }
  let emailLimit;
  try {
    emailLimit = await consumeCustomerAuthRateLimit({
      scope: 'password_reset',
      clientKey: `request-email:${emailKey}`,
      maxAttempts: 3
    });
  } catch (error) {
    console.error('Password reset email limiter unavailable:', error.message);
    return res.json({ ok: true, message: 'If the account exists, a password reset link will be sent.' });
  }
  if (!emailLimit.allowed) {
    res.set('Retry-After', String(emailLimit.retryAfterSeconds));
    return res.json({ ok: true, message: 'If the account exists, a password reset link will be sent.' });
  }
  // Persist the same encrypted intake command for known and unknown
  // addresses; the worker performs the lookup after this generic response.
  if (normalizedEmail) {
    try {
      await enqueueCustomerEmailRequest({
        purpose: 'password_reset',
        email: normalizedEmail
      });
    } catch (error) {
      console.error('Password reset request could not be stored:', error.message);
      return res.status(503).json({ ok: false, error: 'Password reset is temporarily unavailable. Please try again.' });
    }
  }
  return res.json({ ok: true, message: 'If the account exists, a password reset link will be sent.' });
});
app.post('/api/customer/password-reset/complete', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  // Invalid reset tokens must not be usable to force unbounded scrypt work.
  // Keep completion attempts in a separate IP bucket from reset-email requests.
  let attempt;
  try {
    attempt = await consumeCustomerAuthRateLimit({
      scope: 'password_reset',
      clientKey: `complete:${req.ip || 'unknown'}`,
      maxAttempts: 10
    });
  } catch (error) {
    console.error('Password reset completion rate limiter unavailable:', error.message);
    return res.status(503).json({ ok: false, error: 'Password reset is temporarily unavailable.' });
  }
  if (!attempt.allowed) {
    res.set('Retry-After', String(attempt.retryAfterSeconds));
    return res.status(429).json({ ok: false, error: 'Too many reset attempts. Please wait before trying again.' });
  }
  try {
    const reset = await resetCustomerPassword(req.body?.token, req.body?.password);
    return reset ? res.json({ ok: true, message: 'Password updated. Sign in with your new password.' }) : res.status(400).json({ ok: false, error: 'This reset link is invalid, expired, or already used.' });
  } catch (error) {
    if (error instanceof TypeError) return res.status(400).json({ ok: false, error: error.message });
    console.error('Password reset failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not reset the password right now.' });
  }
});

app.get('/api/owner/status', requireSameOrigin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    required: Boolean(ownerPasswordHash),
    authenticated: Boolean(ownerPasswordHash) && req.session.ownerAuthenticated === true
  });
});

app.post('/api/owner/login', requireSameOrigin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!ownerPasswordHash) return res.status(503).json({ ok: false, error: 'Owner authentication is not configured.' });
  // Consume a slot synchronously before expensive scrypt work so parallel
  // requests from one IP cannot all race through the pre-check.
  let attempt;
  try { attempt = await consumeCustomerAuthRateLimit({ scope: 'login', clientKey: req.ip || 'unknown', maxAttempts: 10 }); }
  catch (error) { console.error('Customer login rate limiter unavailable:', error.message); return res.status(503).json({ ok: false, error: 'Login is temporarily unavailable.' }); }
  if (!attempt.allowed) {
    res.set('Retry-After', String(attempt.retryAfterSeconds));
    return res.status(429).json({ ok: false, error: 'Too many login attempts. Please wait before trying again.' });
  }

  const password = req.body?.password;
  let valid = false;
  try {
    valid = await verifyAppOwnerPassword(password, ownerPasswordHash);
  } catch (error) {
    console.error('Owner password verification failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Owner login is temporarily unavailable.' });
  }
  if (!valid) {
    return res.status(401).json({ ok: false, error: 'Incorrect owner password.' });
  }

  try {
    await new Promise((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
    req.session.ownerAuthenticated = true;
    await saveSession(req);
    return res.json({ ok: true, authenticated: true });
  } catch (error) {
    console.error('Owner login session could not be saved:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not establish a secure owner session.' });
  }
});

app.use('/api', limitHttpRequests, requireWorkspaceAuth);
app.use('/auth', limitHttpRequests, requireWorkspaceAuth);

app.post('/api/owner/logout', requireSameOrigin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  req.session.destroy((error) => {
    if (error) return res.status(500).json({ ok: false, error: 'Could not end the owner session.' });
    res.clearCookie('dm_pilot.sid');
    return res.json({ ok: true });
  });
});

app.get('/api/status', async (req, res) => {
  try {
    const accounts = await listTenantInstagramAccounts(req.auth.tenantId);
    const selected = accounts.find((account) => account.id === req.session.igAccountId) || null;
    if (!selected) {
      req.session.igAccountId = null;
      req.session.igUsername = null;
    }
    res.set('Cache-Control', 'no-store');
    return res.json({
      connected: Boolean(selected),
      username: selected?.username || null,
      accountId: selected?.id || null,
      accounts,
      requiresAccountSelection: accounts.length > 1 && !selected,
      configured: configMissing().length === 0
    });
  } catch (error) {
    console.error('Loading private account status failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not load your private account status.' });
  }
});

app.get('/auth/meta', limitHttpRequests, requireSameOrigin, async (req, res) => {
  const missing = configMissing();
  if (missing.length) {
    return res.status(503).send(`DM Pilot setup is incomplete. Missing server configuration: ${missing.join(', ')}`);
  }
  const state = randomBytes(32).toString('hex');
  req.session.oauthState = state;
  const url = buildUnifiedLoginUrl({
    appId: process.env.META_APP_ID,
    configId: process.env.META_CONFIG_ID,
    redirectUri: process.env.META_REDIRECT_URI,
    state
  });
  try {
    // The OAuth state must be durable before the browser leaves for Meta.
    await saveSession(req);
    res.redirect(url);
  } catch (error) {
    console.error('Could not persist OAuth session state:', error.message);
    res.status(503).send('Could not start a secure Instagram login session. Please try again.');
  }
});

app.get('/auth/meta/callback', limitHttpRequests, async (req, res) => {
  try {
    const returnedState = typeof req.query.state === 'string' ? req.query.state : null;
    const validState = isValidOAuthState(req.session.oauthState, returnedState);
    if (!validState) {
      return res.status(400).send('Login was not completed or the security state did not match.');
    }

    // Consume and persist the one-time state only after the provider's state
    // matches the session value. Even OAuth error callbacks must prove state.
    req.session.oauthState = null;
    await saveSession(req);

    const hasProviderError = Object.prototype.hasOwnProperty.call(req.query, 'error');
    if (hasProviderError) {
      return res.status(400).send('Instagram connection was cancelled or denied. You can try connecting again.');
    }

    // Parse the provider input only after the session-bound state matched.
    // Invalid values throw a typed error handled below; they never reach Meta.
    const authorizationCode = requireMetaAuthorizationCode(req.query.code);

    await regenerateSessionPreservingOwnerAuth(req);

    const token = await exchangeUnifiedLoginCode({
      code: authorizationCode,
      appId: process.env.META_APP_ID,
      appSecret: process.env.META_APP_SECRET,
      redirectUri: process.env.META_REDIRECT_URI
    });
    const accounts = await listAssignedInstagramAccounts(token.accessToken);
    if (!accounts.length) {
      return res.status(400).send('Unified Login succeeded, but no Instagram professional accounts were shared with this app. Check that the Instagram account is an asset of the selected business portfolio and is included in the configuration.');
    }

    const expiresAt = token.expiresIn === null ? null : new Date(Date.now() + token.expiresIn * 1000);
    const connectedAccounts = [];
    for (const account of accounts) {
      let webhookSubscribed = false;
      try {
        await subscribeInstagramAccountToMessages(account.id, token.accessToken);
        webhookSubscribed = true;
      } catch (webhookError) {
        console.warn('Instagram account messaging webhook subscription failed:', webhookError.metaType || 'permission/configuration');
      }
      await saveTenantInstagramAccount({
        tenantId: req.auth.tenantId,
        instagramUserId: account.id,
        username: account.username,
        accessToken: token.accessToken,
        tokenExpiresAt: expiresAt
      });
      connectedAccounts.push({ ...account, webhookSubscribed });
    }

    req.session.igAccounts = connectedAccounts;
    if (connectedAccounts.length === 1) {
      req.session.igAccountId = connectedAccounts[0].id;
      req.session.igUsername = connectedAccounts[0].username;
    } else {
      req.session.igAccountId = null;
      req.session.igUsername = null;
    }
    await saveSession(req);
    res.redirect('/?connected=1');
  } catch (error) {
    if (error?.code === 'INVALID_META_AUTHORIZATION_CODE') {
      return res.status(400).send('Login was not completed or the authorization code was invalid.');
    }
    console.error('Instagram Unified Login callback failed:', error.metaType || error.message);
    res.status(500).send('Instagram connection failed. Check Meta configuration and server setup, then try again.');
  }
});

app.get('/api/accounts/available', requireSameOrigin, async (req, res) => {
  try {
    const accounts = await listTenantInstagramAccounts(req.auth.tenantId);
    return res.json({ ok: true, accounts });
  } catch (error) {
    console.error('Listing connected Instagram accounts failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not load connected Instagram accounts.' });
  }
});

app.post('/api/accounts/select', requireSameOrigin, async (req, res) => {
  const accountId = String(req.body.accountId || '');
  try {
    // The native owner app has its own owner-authenticated session and does
    // not inherit the browser's OAuth session. Verify the account is still an
    // active installation asset in the single-owner database before selecting.
    const stored = await getTenantInstagramAccount(accountId, req.auth.tenantId);
    if (!stored) return res.status(404).json({ ok: false, error: 'This Instagram account is no longer connected or available to this installation.' });
    req.session.igAccountId = accountId;
    req.session.igUsername = stored.username;
    await saveSession(req);
    res.json({ ok: true, account: { id: accountId, username: stored.username } });
  } catch (error) {
    console.error('Account selection failed:', error.message);
    res.status(503).json({ ok: false, error: 'Persistent storage is unavailable.' });
  }
});

app.post('/api/disconnect', requireSameOrigin, async (req, res) => {
  try {
    if (req.session.igAccountId) await deactivateTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    // Disconnect only the Instagram connection. Keep the DM Pilot owner session
    // alive so removing an account does not unexpectedly sign out the installer.
    req.session.igAccountId = null;
    req.session.igUsername = null;
    req.session.igAccounts = [];
    req.session.oauthState = null;
    await saveSession(req);
    return res.json({ ok: true });
  } catch (error) {
    console.error('Disconnect failed:', error.message);
    return res.status(503).json({ ok: false });
  }
});

app.get('/api/inbox', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) {
    return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  }
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const before = req.query.before || null;
    if (!isValidInboxCursor(before)) {
      return res.status(400).json({ ok: false, error: 'Invalid inbox cursor.' });
    }
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50));
    const rows = await getTenantInboxMessages(account.id, req.auth.tenantId, limit + 1, before);
    const page = buildInboxPage(rows, limit);
    return res.json({ ok: true, ...page });
  } catch (error) {
    console.error('Loading inbox failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not load inbox from persistent storage.' });
  }
});

app.get('/api/analytics', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) {
    return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  }
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const analytics = await getTenantAccountAnalytics(account.id, req.auth.tenantId);
    return res.json({ ok: true, analytics });
  } catch (error) {
    console.error('Loading analytics failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not load analytics from persistent storage.' });
  }
});

app.post('/api/ai/test', requireSameOrigin, limitAiActions, async (req, res) => {
  if (!req.session.igAccountId) {
    return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  }
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const reply = await generateInstagramReply({
      incomingText: 'This is a private DM Pilot AI connectivity test. Reply with exactly: DM Pilot AI test successful.',
      replyInstructions: 'For this connectivity test, return exactly: DM Pilot AI test successful.'
    });
    console.info('AI provider connectivity test succeeded.');
    return res.json({ ok: true, reply });
  } catch (error) {
    console.warn('AI provider connectivity test failed:', error.providerStatus || 'request_error');
    return res.status(502).json({
      ok: false,
      error: 'AI test failed. Check AI_API_KEY, AI_BASE_URL, and AI_MODEL in Render environment variables.'
    });
  }
});

app.post('/api/inbox/:id/test-reply', requireSameOrigin, limitAiActions, async (req, res) => {
  if (!req.session.igAccountId) return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  if (!/^\d+$/.test(String(req.params.id || ''))) return res.status(400).json({ ok: false, error: 'Invalid inbox message.' });
  let reserved;
  let stage = 'account_lookup';
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    if (!account.accessToken) return res.status(409).json({ ok: false, error: 'Reconnect Instagram before testing message sending.' });
    stage = 'reserve_message';
    reserved = await reserveTenantTestReply(req.params.id, account.id, req.auth.tenantId);
    if (!reserved) return res.status(409).json({ ok: false, error: 'This message is already replied to, outside the reply window, or not eligible for a one-time test.' });
    if (!isWithinInstagramReplyWindow(reserved.timestamp)) {
      const error = new Error('The Instagram reply window has expired.');
      await failWebhookMessageSend(reserved.id, reserved.attempts, error);
      return res.status(409).json({ ok: false, error: error.message });
    }
    stage = 'load_reply_settings';
    const settings = await getTenantAccountSettings(account.id, req.auth.tenantId);
    stage = 'ai_generate_reply';
    const reply = await generateInstagramReply({
      incomingText: reserved.messageText,
      replyInstructions: settings.replyInstructions
    });

    // The one-time path must recheck the Instagram reply window and workspace
    // ownership after AI generation, immediately before calling Meta.
    if (!isWithinInstagramReplyWindow(reserved.timestamp)) {
      await completeWebhookMessage(reserved.id, { expectedAttempt: reserved.attempts });
      return res.status(409).json({ ok: false, error: 'The Instagram reply window expired while generating the reply. No message was sent.' });
    }
    const stillAuthorizedToSend = await canSendTenantTestReply(
      reserved.id, account.id, req.auth.tenantId, reserved.attempts
    );
    if (!stillAuthorizedToSend) {
      await completeWebhookMessage(reserved.id, { expectedAttempt: reserved.attempts });
      return res.status(409).json({ ok: false, error: 'The Instagram account or workspace is no longer active. No message was sent.' });
    }

    stage = 'instagram_send_api';
    const sent = await sendInstagramTextMessage({
      instagramUserId: account.instagramUserId,
      recipientId: reserved.senderId,
      accessToken: account.accessToken,
      text: reply
    });
    stage = 'save_send_confirmation';
    const completed = await completeWebhookMessage(reserved.id, { responseSent: true, expectedAttempt: reserved.attempts });
    if (!completed) throw new Error('Meta confirmed the send, but DM Pilot could not persist the confirmation; manual review required.');
    console.info('One-off Instagram test reply sent successfully.');
    return res.json({ ok: true, reply, messageId: sent.messageId });
  } catch (error) {
    if (reserved) await failWebhookMessageSend(reserved.id, reserved.attempts, error).catch(() => {});
    console.warn('One-off Instagram test reply failed:', JSON.stringify({
      stage,
      errorName: error?.name || 'Error',
      providerStatus: error.providerStatus || null,
      providerCode: error.providerCode || null,
      providerMessage: error.providerMessage || null,
      retryAfter: error.retryAfter || null,
      providerFinishReason: error.providerFinishReason || null,
      metaCode: error.metaCode || null,
      message: String(error?.message || 'Unknown error').slice(0, 240)
    }));
    return res.status(502).json({ ok: false, error: 'The one-time Instagram reply could not be confirmed. Check Render logs; do not retry the same message automatically.' });
  }
});

app.get('/api/automation/status', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const settings = await getTenantAccountSettings(account.id, req.auth.tenantId);
    const [worker, proof] = await Promise.all([getWorkerHeartbeat(45), getTenantAccountAutomationProof(account.id, req.auth.tenantId)]);
    return res.json({ ok: true, readiness: buildAutomationReadiness({ account, settings, worker, proof }) });
  } catch (error) {
    console.error('Loading automation readiness failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not load automation readiness.' });
  }
});


app.post('/api/automation/enable', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) return res.status(401).json({ ok: false, error: 'Connect and select your Instagram account first.' });
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const settings = await getTenantAccountSettings(account.id, req.auth.tenantId);
    const [worker, proof] = await Promise.all([getWorkerHeartbeat(45), getTenantAccountAutomationProof(account.id, req.auth.tenantId)]);
    const readiness = buildAutomationReadiness({ account, settings, worker, proof });
    if (!readiness.canEnable) {
      return res.status(409).json({ ok: false, error: 'Automation is still locked. Complete every readiness check first.', readiness });
    }
    await saveTenantAccountSettings(account.id, req.auth.tenantId, { replyInstructions: settings.replyInstructions, automationEnabled: true });
    return res.json({ ok: true, automationEnabled: true });
  } catch (error) {
    console.error('Enabling automation failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not safely enable automation.' });
  }
});

app.post('/api/automation/disable', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) return res.status(401).json({ ok: false, error: 'Connect and select your Instagram account first.' });
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const settings = await getTenantAccountSettings(account.id, req.auth.tenantId);
    await saveTenantAccountSettings(account.id, req.auth.tenantId, { replyInstructions: settings.replyInstructions, automationEnabled: false });
    return res.json({ ok: true, automationEnabled: false });
  } catch (error) {
    console.error('Disabling automation failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not pause automation.' });
  }
});

app.get('/api/instructions', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) {
    return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  }
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const settings = await getTenantAccountSettings(account.id, req.auth.tenantId);
    return res.json({
      ok: true,
      instructions: settings.replyInstructions,
      automationEnabled: settings.automationEnabled,
      updatedAt: settings.updatedAt
    });
  } catch (error) {
    console.error('Loading instructions failed:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not load settings from persistent storage.' });
  }
});

app.post('/api/instructions', requireSameOrigin, async (req, res) => {
  if (!req.session.igAccountId) return res.status(401).json({ ok: false, error: 'Connect and select an Instagram account first.' });
  try {
    const account = await getTenantInstagramAccount(req.session.igAccountId, req.auth.tenantId);
    if (!account) return res.status(404).json({ ok: false, error: 'Instagram account is not connected.' });
    const value = String(req.body.instructions || '').slice(0, 6000);
    await saveTenantAccountSettings(account.id, req.auth.tenantId, { replyInstructions: value, automationEnabled: false });
    res.json({ ok: true, automationEnabled: false });
  } catch (error) {
    console.error('Saving instructions failed:', error.message);
    res.status(503).json({ ok: false, error: 'Could not save settings to persistent storage.' });
  }
});

app.get('/webhook', (req, res) => {
  const challenge = getVerifiedWebhookChallenge({
    mode: req.query['hub.mode'],
    token: req.query['hub.verify_token'],
    challenge: req.query['hub.challenge'],
    verifyToken: process.env.META_VERIFY_TOKEN
  });
  if (challenge === null) return res.sendStatus(403);
  return res.type('text/plain').status(200).send(challenge);
});

app.post('/webhook', async (req, res) => {
  if (!validWebhookSignature(req)) {
    console.warn('Rejected Instagram webhook: signature verification failed.');
    return res.sendStatus(403);
  }
  try {
    const messages = extractIncomingMessages(req.body);
    let stored = 0;
    let unknownAccounts = 0;
    for (const message of messages) {
      const result = await enqueueIncomingInstagramMessage(message);
      if (result?.status === 'unknown_account') unknownAccounts += 1;
      else stored += 1;
    }
    console.info('Instagram webhook processed:', JSON.stringify({
      object: req.body?.object || null,
      entries: Array.isArray(req.body?.entry) ? req.body.entry.length : 0,
      extractedMessages: messages.length,
      storedMessages: stored,
      unknownAccountMessages: unknownAccounts
    }));
    return res.sendStatus(200);
  } catch (error) {
    console.error('Verified webhook could not be persisted:', error.message);
    return res.sendStatus(503);
  }
});

export { app };

if (process.env.DM_PILOT_NO_LISTEN !== 'true') {
  app.listen(port, () => console.log(`DM Pilot listening on ${port}`));
}
