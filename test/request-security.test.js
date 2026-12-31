import test from 'node:test';
import assert from 'node:assert/strict';
import { isSameOriginRequest } from '../lib/request-security.js';

test('accepts same-origin browser requests', () => {
  assert.equal(isSameOriginRequest({
    origin: 'https://dm-pilot.example',
    secFetchSite: 'same-origin',
    expectedOrigin: 'https://dm-pilot.example'
  }), true);
});

test('rejects cross-origin, cross-site, malformed, and missing-origin requests', () => {
  const expectedOrigin = 'https://dm-pilot.example';
  assert.equal(isSameOriginRequest({ origin: 'https://attacker.example', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'https://dm-pilot.example', secFetchSite: 'cross-site', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ origin: 'null', expectedOrigin }), false);
  assert.equal(isSameOriginRequest({ expectedOrigin }), false);
});
