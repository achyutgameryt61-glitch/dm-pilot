import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUnifiedLoginUrl, exchangeUnifiedLoginCode, listAssignedInstagramAccounts } from '../lib/meta-unified-login.js';

test('builds Instagram Login URL with only the messaging scopes', () => {
  const url = new URL(buildUnifiedLoginUrl({
    appId: 'app-1', redirectUri: 'https://example.com/callback', state: 'state-1'
  }));
  assert.equal(url.origin + url.pathname, 'https://www.instagram.com/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'app-1');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), 'instagram_business_basic,instagram_business_manage_messages');
  assert.equal(url.searchParams.get('state'), 'state-1');
  assert.equal(url.searchParams.get('enable_fb_login'), '0');
});

test('exchanges short-lived code for long-lived Instagram token', async () => {
  const requests = [];
  const result = await exchangeUnifiedLoginCode({
    code: 'one-time-code', appId: 'app-1', appSecret: 'secret', redirectUri: 'https://example.com/callback',
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), options });
      if (requests.length === 1) return { ok: true, json: async () => ({ access_token: 'short-token', user_id: 123 }) };
      return { ok: true, json: async () => ({ access_token: 'long-token', token_type: 'bearer', expires_in: 5184000 }) };
    }
  });
  assert.equal(requests[0].url.href, 'https://api.instagram.com/oauth/access_token');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(new URLSearchParams(requests[0].options.body).get('code'), 'one-time-code');
  assert.equal(requests[1].url.origin, 'https://graph.instagram.com');
  assert.equal(requests[1].url.searchParams.get('grant_type'), 'ig_exchange');
  assert.equal(requests[1].url.searchParams.get('access_token'), 'short-token');
  assert.deepEqual(result, { accessToken: 'long-token', tokenType: 'bearer', expiresIn: 5184000 });
});

test('rejects failed authorization-code exchange without exposing provider response', async () => {
  await assert.rejects(exchangeUnifiedLoginCode({
    code: 'bad', appId: 'app-1', appSecret: 'secret', redirectUri: 'https://example.com/callback',
    fetchImpl: async () => ({ ok: false, json: async () => ({ error_type: 'OAuthException' }) })
  }), (error) => error.message === 'Instagram authorization-code exchange failed.' && error.metaType === 'OAuthException');
});

test('loads the authorized Instagram professional account profile', async () => {
  const result = await listAssignedInstagramAccounts('token', {
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).href, 'https://graph.instagram.com/v27.0/me?fields=user_id%2Cusername');
      assert.equal(options.headers.authorization, 'Bearer token');
      return { ok: true, json: async () => ({ user_id: '123', username: 'reign.thunder_' }) };
    }
  });
  assert.deepEqual(result, [{ id: '123', username: 'reign.thunder_' }]);
});

test('rejects malformed Instagram profile responses', async () => {
  await assert.rejects(listAssignedInstagramAccounts('token', {
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: { code: 10 } }) })
  }), /could not identify/);
});
