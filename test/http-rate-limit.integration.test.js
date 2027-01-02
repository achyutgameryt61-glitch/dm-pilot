import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('shared PostgreSQL HTTP limiter protects API and OAuth routes and returns Retry-After', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run HTTP rate-limit integration tests.'
}, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DM_PILOT_NO_LISTEN = 'true';
  process.env.DATABASE_URL = process.env.DM_PILOT_TEST_DATABASE_URL;
  process.env.DATABASE_SSL = 'disable';
  process.env.SESSION_SECRET = 'http-rate-limit-integration-secret-with-more-than-32-bytes';
  process.env.DM_PILOT_TEST_HTTP_RATE_LIMIT_POINTS = '10';

  const { app } = await import('../server.js');
  const { getPool, closePool } = await import('../lib/account-store.js');
  const { registerCustomer, verifyCustomerEmail } = await import('../lib/customer-accounts.js');
  const pool = getPool();
  let customer;
  let customerCookie;
  let customerIp;
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  process.env.APP_ORIGIN = origin;
  // Give this run a unique client bucket so retries and parallel CI jobs do
  // not inherit another run's counter.
  const forwardedIp = `2001:db8::${randomBytes(4).toString('hex')}`;

  const csrfTokenCache = new Map();
  async function request(path, { method = 'GET', body, cookie, ip = forwardedIp } = {}) {
    const headers = {
      Origin: origin,
      'X-Forwarded-For': ip,
      Accept: 'application/json'
    };
    let requestCookie = cookie;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase())) {
      const cacheKey = `${ip}:${requestCookie || 'anonymous'}`;
      let token = csrfTokenCache.get(cacheKey);
      if (!token) {
        const tokenHeaders = {
          Origin: origin,
          'X-Forwarded-For': ip,
          Accept: 'application/json'
        };
        if (requestCookie) tokenHeaders.Cookie = requestCookie;
        const tokenResponse = await fetch(`${origin}/api/csrf-token`, { headers: tokenHeaders });
        const tokenData = await tokenResponse.json().catch(() => ({}));
        assert.equal(tokenResponse.status, 200, 'a session-bound CSRF token should be issued before a mutation');
        assert.match(tokenData.csrfToken || '', /^[a-f0-9]{64}$/);
        const tokenCookieMatch = (tokenResponse.headers.get('set-cookie') || '').match(/dm_pilot\.sid=([^;]+)/);
        if (tokenCookieMatch) requestCookie = `dm_pilot.sid=${tokenCookieMatch[1]}`;
        token = tokenData.csrfToken;
        csrfTokenCache.set(`${ip}:${requestCookie || 'anonymous'}`, token);
      }
      headers['X-CSRF-Token'] = token;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (requestCookie) headers.Cookie = requestCookie;
    return fetch(`${origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  }

  try {
    const first = await request('/api/customer/status');
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { authenticated: false });

    const second = await request('/auth/meta');
    assert.equal(second.status, 401); // OAuth is workspace-authenticated.

    for (let index = 2; index < 10; index += 1) {
      const allowed = await request('/api/customer/status');
      assert.equal(allowed.status, 200);
      await allowed.json();
    }

    const blocked = await request('/api/customer/claim-legacy');
    assert.equal(blocked.status, 429);
    assert.match(blocked.headers.get('retry-after') || '', /^\d+$/);
    assert.deepEqual(await blocked.json(), {
      ok: false,
      error: 'Too many requests. Please wait before trying again.'
    });

    // Liveness remains available while application API traffic is throttled.
    const live = await fetch(`${origin}/health/live`);
    assert.equal(live.status, 200);

    // The narrower six-per-minute AI budget must also be shared through
    // PostgreSQL. Keep the customer unconnected so accepted calls stop before
    // AI-provider traffic; the seventh request should be throttled first.
    const suffix = randomBytes(8).toString('hex');
    const email = `ai-limit-${suffix}@example.test`;
    customer = await registerCustomer({ email, password: `ai-limit-test-${suffix}-password` });
    assert.equal(customer.created, true);
    assert.equal(await verifyCustomerEmail(customer.verificationToken), true);
    customerIp = `2001:db8::${randomBytes(4).toString('hex')}`;
    const login = await request('/api/customer/login', {
      method: 'POST', ip: customerIp,
      body: { email, password: `ai-limit-test-${suffix}-password` }
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    assert.equal(loginBody.authenticated, true);
    const cookieMatch = login.headers.get('set-cookie')?.match(/dm_pilot\.sid=([^;]+)/);
    assert.ok(cookieMatch, 'customer login should establish a session cookie');
    customerCookie = `dm_pilot.sid=${cookieMatch[1]}`;

    for (let index = 0; index < 6; index += 1) {
      const aiTest = await request('/api/ai/test', {
        method: 'POST', ip: customerIp, cookie: customerCookie, body: {}
      });
      assert.equal(aiTest.status, 401);
      assert.match((await aiTest.json()).error, /Connect and select an Instagram account/);
    }
    const throttledAiTest = await request('/api/ai/test', {
      method: 'POST', ip: customerIp, cookie: customerCookie, body: {}
    });
    assert.equal(throttledAiTest.status, 429);
    assert.match(throttledAiTest.headers.get('retry-after') || '', /^\d+$/);
    assert.deepEqual(await throttledAiTest.json(), {
      ok: false,
      error: 'Too many AI actions. Please wait before trying again.'
    });
  } finally {
    if (customerCookie && customerIp) {
      await request('/api/customer/logout', {
        method: 'POST', ip: customerIp, cookie: customerCookie
      }).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    if (customer?.userId) await pool.query('DELETE FROM customer_users WHERE id = $1', [customer.userId]).catch(() => {});
    if (customer?.tenantId) await pool.query('DELETE FROM tenants WHERE id = $1', [customer.tenantId]).catch(() => {});
    await closePool();
  }
});
