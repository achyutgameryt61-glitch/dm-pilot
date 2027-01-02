import test from 'node:test';
import assert from 'node:assert/strict';
import { applySecurityHeaders } from '../lib/security-headers.js';

function response(path = '/') {
  const headers = new Map();
  return {
    req: { path },
    headers,
    setHeader(name, value) { headers.set(name.toLowerCase(), value); }
  };
}

test('sets baseline browser security headers', () => {
  const res = response();
  applySecurityHeaders(res);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(res.headers.get('content-security-policy'), /object-src 'none'/);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(res.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  assert.equal(res.headers.has('strict-transport-security'), false);
});

test('enables HSTS only in production', () => {
  const res = response();
  applySecurityHeaders(res, { production: true });
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
});

test('prevents caching authentication and API responses', () => {
  for (const path of ['/api/status', '/auth/meta/callback']) {
    const res = response(path);
    applySecurityHeaders(res);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('pragma'), 'no-cache');
  }
  const page = response('/');
  applySecurityHeaders(page);
  assert.equal(page.headers.has('cache-control'), false);
});
