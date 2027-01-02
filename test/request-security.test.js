import test from 'node:test';
import assert from 'node:assert/strict';
import { isSameOriginRequest, isValidAppOrigin, isValidMetaRedirectUri } from '../lib/request-security.js';

test('accepts valid public origins and optional trailing slash', () => {
  assert.equal(isValidAppOrigin('https://dm-pilot.example'), true);
  assert.equal(isValidAppOrigin('https://dm-pilot.example/'), true);
  assert.equal(isValidAppOrigin('https://dm-pilot.example', { requireHttps: true }), true);
  assert.equal(isValidAppOrigin('http://localhost:3000'), true);
});

test('rejects unsafe or non-origin APP_ORIGIN values', () => {
  for (const value of [
    '', 'not-a-url', 'javascript:alert(1)', 'https://user:pass@example.com',
    'https://example.com/path', 'https://example.com?x=1', 'https://example.com#x'
  ]) assert.equal(isValidAppOrigin(value), false, String(value));
  assert.equal(isValidAppOrigin('http://dm-pilot.example', { requireHttps: true }), false);
});

test('accepts same-origin browser requests', () => {
  assert.equal(isSameOriginRequest({
    origin: 'https://dm-pilot.example',
    secFetchSite: 'same-origin',
    expectedOrigin: 'https://dm-pilot.example'
  }), true);
});

test('accepts same-origin fetch metadata when GET omits the Origin header', () => {
  assert.equal(isSameOriginRequest({
    secFetchSite: 'same-origin',
    expectedOrigin: 'https://dm-pilot.example'
  }), true);
});

test('rejects cross-origin, cross-site, malformed, and untrusted missing-origin requests', () => {
  const expectedOrigin = 'https://dm-pilot.example';
  assert.equal(isSameOriginRequest({ origin: 'https://attacker.example', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'https://dm-pilot.example', secFetchSite: 'cross-site', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'null', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'https://dm-pilot.example/path', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'https://user@dm-pilot.example', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'https://dm-pilot.example/', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'https://dm-pilot.example', expectedOrigin: 'https://dm-pilot.example/path' }), false);
  assert.equal(isSameOriginRequest({ expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ expectedOrigin, secFetchSite: 'cross-site' }), false);
});


test('requires the Meta OAuth callback to match the configured app origin exactly', () => {
  assert.equal(isValidMetaRedirectUri(
    'https://dm-pilot.example/auth/meta/callback',
    'https://dm-pilot.example'
  ), true);
  for (const value of [
    'https://attacker.example/auth/meta/callback',
    'http://dm-pilot.example/auth/meta/callback',
    'https://dm-pilot.example/auth/meta/callback/',
    'https://dm-pilot.example/auth/meta/callback?next=https://attacker.example',
    'https://user@dm-pilot.example/auth/meta/callback'
  ]) {
    assert.equal(isValidMetaRedirectUri(value, 'https://dm-pilot.example'), false);
  }
  assert.equal(isValidMetaRedirectUri('https://dm-pilot.example/auth/meta/callback', 'not-an-origin'), false);
});

test('validates one-time Meta OAuth state using strict 64-hex values and constant-time comparison', async () => {
  const { isValidOAuthState } = await import('../lib/request-security.js');
  const expected = 'a'.repeat(64);
  assert.equal(isValidOAuthState(expected, expected), true);
  assert.equal(isValidOAuthState(expected, 'b'.repeat(64)), false);
  assert.equal(isValidOAuthState(expected, 'a'.repeat(63)), false);
  assert.equal(isValidOAuthState(expected, 'a'.repeat(64) + 'b'), false);
  assert.equal(isValidOAuthState(expected, 'g'.repeat(64)), false);
  assert.equal(isValidOAuthState(expected, ['a'.repeat(64)]), false);
  assert.equal(isValidOAuthState(null, expected), false);
  assert.equal(isValidOAuthState(expected, undefined), false);
});

test('every browser mutation route has explicit CSRF protection and OAuth callback state validation', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');

  const mutationRoutes = [...source.matchAll(
    /app\.(?:post|put|patch|delete)\(['"]([^'"]+)['"],([^\n]*)/g
  )];
  assert.ok(mutationRoutes.length >= 15, 'expected all application mutation routes to be covered');

  for (const [, route, middleware] of mutationRoutes) {
    if (route === '/webhook') {
      assert.match(source, /app\.post\('\/webhook',[\s\S]*?if \(!validWebhookSignature\(req\)\)/);
    } else {
      assert.match(middleware, /requireSameOrigin/, `${route} must enforce same-origin protection`);
    }
  }

  assert.match(source, /cookie:\s*\{[\s\S]*?httpOnly:\s*true[\s\S]*?sameSite:\s*'lax'[\s\S]*?secure:\s*isProduction/);
  assert.match(source, /app\.get\('\/auth\/meta', limitHttpRequests, requireSameOrigin/);

  const callbackStart = source.indexOf("app.get('/auth/meta/callback'");
  const callbackEnd = source.indexOf("\n});", callbackStart);
  assert.ok(callbackStart >= 0 && callbackEnd > callbackStart);
  const callback = source.slice(callbackStart, callbackEnd);
  const stateCheck = callback.indexOf('isValidOAuthState(req.session.oauthState, returnedState)');
  const consumeState = callback.indexOf('req.session.oauthState = null');
  const providerError = callback.indexOf("hasOwnProperty.call(req.query, 'error')");
  const codeExchange = callback.indexOf('exchangeInstagramAuthorizationCode(');
  assert.ok(stateCheck >= 0 && stateCheck < consumeState);
  assert.ok(consumeState < providerError && providerError < codeExchange);
  assert.match(callback, /isValidOAuthState\(req\.session\.oauthState, returnedState\)/);
});

test('rejects malformed Meta authorization codes before provider exchange', async () => {
  const { requireMetaAuthorizationCode } = await import('../lib/request-security.js');
  assert.equal(requireMetaAuthorizationCode('valid-meta-code'), 'valid-meta-code');
  for (const value of [undefined, null, ['a', 'b'], '', 'x'.repeat(4097), 'bad\\r\\nheader', 'bad\\0value']) {
    assert.throws(
      () => requireMetaAuthorizationCode(value),
      (error) => error instanceof TypeError && error.code === 'INVALID_META_AUTHORIZATION_CODE'
    );
  }
});

test('all state-changing requests use a session-bound synchronizer CSRF token; only signed Meta webhooks bypass it', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /app\.use\(csrfTokenProtection\)/);
  assert.match(source, /function csrfTokenProtection\(req, res, next\)/);
  assert.match(source, /req\.session\?\.csrfToken/);
  assert.match(source, /req\.get\('x-csrf-token'\)/);
  assert.match(source, /req\.method === 'POST' && req\.path === '\/webhook'/);
  assert.match(source, /app\.get\('\/api\/csrf-token', requireSameOrigin/);
  assert.match(source, /getOrCreateCsrfToken\(req\.session\)/);
});
