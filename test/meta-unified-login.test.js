import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnifiedLoginUrl,
  exchangeUnifiedLoginCode,
  listAssignedInstagramAccounts
} from '../lib/meta-unified-login.js';

test('builds Unified Login URL with config_id and no explicit scope', () => {
  const url = new URL(buildUnifiedLoginUrl({
    appId: 'app-1', configId: 'config-1',
    redirectUri: 'https://example.com/callback', state: 'state-1'
  }));
  assert.equal(url.origin + url.pathname, 'https://www.facebook.com/dialog/oauth');
  assert.equal(url.searchParams.get('client_id'), 'app-1');
  assert.equal(url.searchParams.get('config_id'), 'config-1');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('override_default_response_type'), 'true');
  assert.equal(url.searchParams.has('scope'), false);
});

test('exchanges code through Graph API and returns only normalized token data', async () => {
  let requested;
  const result = await exchangeUnifiedLoginCode({
    code: 'one-time-code', appId: 'app-1', appSecret: 'secret',
    redirectUri: 'https://example.com/callback',
    fetchImpl: async (url, options) => {
      requested = { url: new URL(url), options };
      return { ok: true, json: async () => ({ access_token: 'private-token', token_type: 'bearer', expires_in: 3600 }) };
    }
  });
  assert.equal(requested.url.origin, 'https://graph.facebook.com');
  assert.equal(requested.url.pathname.endsWith('/oauth/access_token'), true);
  assert.equal(requested.url.searchParams.get('code'), 'one-time-code');
  assert.ok(requested.options.signal instanceof AbortSignal);
  assert.equal(requested.options.method, 'GET');
  assert.equal(requested.options.redirect, 'error');
  assert.deepEqual(result, { accessToken: 'private-token', tokenType: 'bearer', expiresIn: 3600 });
});

test('rejects failed token exchange without exposing provider response', async () => {
  await assert.rejects(
    exchangeUnifiedLoginCode({
      code: 'bad', appId: 'app-1', appSecret: 'secret', redirectUri: 'https://example.com/callback',
      fetchImpl: async () => ({ ok: false, json: async () => ({ error: { message: 'secret detail', type: 'OAuthException' } }) })
    }),
    (error) => error.message === 'Meta authorization-code exchange failed.' && error.metaType === 'OAuthException'
  );
});

test('lists shared Instagram accounts and deduplicates IDs', async () => {
  const result = await listAssignedInstagramAccounts('token', {
    fetchImpl: async (_url, options) => { assert.equal(options.headers.authorization, 'Bearer token'); return ({ ok: true, json: async () => ({ data: [
      { id: '123', username: 'reign.thunder_' },
      { id: '123', username: 'duplicate' },
      { id: '456', username: 'second' }
    ] }) }); }
  });
  assert.deepEqual(result, [
    { id: '123', username: 'reign.thunder_' },
    { id: '456', username: 'second' }
  ]);
});

test('rejects malformed account discovery responses', async () => {
  await assert.rejects(
    listAssignedInstagramAccounts('token', {
      fetchImpl: async () => ({ ok: false, json: async () => ({ error: { code: 10 } }) })
    }),
    /could not list/
  );
});

test('rejects an unsafe Meta account pagination URL before forwarding the bearer token', async () => {
  let calls = 0;
  await assert.rejects(listAssignedInstagramAccounts('sensitive-token', {
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          data: [],
          paging: { next: 'http://graph.facebook.com/v27.0/me/assigned_instagram_accounts?after=cursor' }
        })
      };
    }
  }), /unexpected account pagination URL/);
  assert.equal(calls, 1);
});
