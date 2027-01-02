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
  process.env.DM_PILOT_TEST_HTTP_RATE_LIMIT_POINTS = '2';

  const { app } = await import('../server.js');
  const { closePool } = await import('../lib/account-store.js');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  process.env.APP_ORIGIN = origin;
  // Give this run a unique client bucket so retries and parallel CI jobs do
  // not inherit another run's counter.
  const forwardedIp = `2001:db8::${randomBytes(4).toString('hex')}`;

  async function request(path) {
    return fetch(`${origin}${path}`, {
      headers: {
        Origin: origin,
        'X-Forwarded-For': forwardedIp,
        Accept: 'application/json'
      }
    });
  }

  try {
    const first = await request('/api/customer/status');
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { authenticated: false });

    const second = await request('/auth/meta');
    assert.equal(second.status, 401); // OAuth is workspace-authenticated.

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
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closePool();
  }
});
