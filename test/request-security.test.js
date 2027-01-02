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
