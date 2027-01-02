import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInstagramLoginUrl,
  exchangeInstagramAuthorizationCode,
  exchangeShortLivedInstagramToken,
  refreshInstagramLongLivedToken,
  getInstagramAccountProfile
} from '../lib/meta-unified-login.js';

test('builds Instagram Business Login URL with the no-Facebook-Page permission set', () => {
  const url = new URL(buildInstagramLoginUrl({
    appId: 'instagram-app-1',
    redirectUri: 'https://example.com/auth/meta/callback',
    state: 'state-1'
  }));
  assert.equal(url.origin + url.pathname, 'https://www.instagram.com/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'instagram-app-1');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://example.com/auth/meta/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), 'instagram_business_basic,instagram_business_manage_messages');
  assert.equal(url.searchParams.get('state'), 'state-1');
  assert.equal(url.searchParams.get('enable_fb_login'), 'false');
});

test('exchanges authorization code using Instagram OAuth form data', async () => {
  let request;
  const result = await exchangeInstagramAuthorizationCode({
    code: 'one-time-code',
    appId: 'instagram-app-1',
    appSecret: 'instagram-secret',
    redirectUri: 'https://example.com/auth/meta/callback',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return {
        ok: true,
        json: async () => ({ data: [{
          access_token: 'short-token',
          user_id: 'ig-user-1',
          permissions: 'instagram_business_basic,instagram_business_manage_messages'
        }] })
      };
    }
  });
  assert.equal(request.url, 'https://api.instagram.com/oauth/access_token');
  assert.equal(request.options.method, 'POST');
  assert.ok(request.options.body instanceof FormData);
  assert.equal(request.options.body.get('client_id'), 'instagram-app-1');
  assert.equal(request.options.body.get('client_secret'), 'instagram-secret');
  assert.equal(request.options.body.get('grant_type'), 'authorization_code');
  assert.equal(request.options.body.get('redirect_uri'), 'https://example.com/auth/meta/callback');
  assert.equal(request.options.body.get('code'), 'one-time-code');
  assert.deepEqual(result, {
    accessToken: 'short-token',
    userId: 'ig-user-1',
    permissions: ['instagram_business_basic', 'instagram_business_manage_messages']
  });
});

test('exchanges short-lived token for a 60-day long-lived Instagram User token', async () => {
  let request;
  const result = await exchangeShortLivedInstagramToken({
    accessToken: 'short-token',
    appSecret: 'instagram-secret',
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return { ok: true, json: async () => ({ access_token: 'long-token', token_type: 'bearer', expires_in: 5_184_000 }) };
    }
  });
  assert.equal(request.url.origin, 'https://graph.instagram.com');
  assert.equal(request.url.pathname, '/v27.0/access_token');
  assert.equal(request.url.searchParams.get('grant_type'), 'ig_exchange_token');
  assert.equal(request.url.searchParams.get('client_secret'), 'instagram-secret');
  assert.equal(request.url.searchParams.get('access_token'), 'short-token');
  assert.equal(request.options.redirect, 'error');
  assert.deepEqual(result, { accessToken: 'long-token', tokenType: 'bearer', expiresIn: 5_184_000 });
});

test('refreshes a long-lived Instagram User token', async () => {
  let request;
  const result = await refreshInstagramLongLivedToken({
    accessToken: 'long-token',
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return { ok: true, json: async () => ({ access_token: 'refreshed-token', token_type: 'bearer', expires_in: 5_184_000 }) };
    }
  });
  assert.equal(request.url.origin, 'https://graph.instagram.com');
  assert.equal(request.url.pathname, '/v27.0/refresh_access_token');
  assert.equal(request.url.searchParams.get('grant_type'), 'ig_refresh_token');
  assert.equal(request.url.searchParams.get('access_token'), 'long-token');
  assert.deepEqual(result, { accessToken: 'refreshed-token', tokenType: 'bearer', expiresIn: 5_184_000 });
});

test('loads the Instagram professional account identity from /me', async () => {
  let request;
  const result = await getInstagramAccountProfile('long-token', {
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return { ok: true, json: async () => ({ data: [{
        user_id: 'ig-user-1', username: 'pilot_business', account_type: 'Business'
      }] }) };
    }
  });
  assert.equal(request.url.origin, 'https://graph.instagram.com');
  assert.equal(request.url.pathname, '/v27.0/me');
  assert.equal(request.url.searchParams.get('fields'), 'user_id,username,account_type');
  assert.equal(request.options.headers.authorization, 'Bearer long-token');
  assert.deepEqual(result, { id: 'ig-user-1', username: 'pilot_business', accountType: 'Business' });
});

test('rejects provider token failures without exposing response bodies', async () => {
  await assert.rejects(
    exchangeShortLivedInstagramToken({
      accessToken: 'short-token',
      appSecret: 'secret',
      fetchImpl: async () => ({ ok: false, json: async () => ({ error_type: 'OAuthException', error_message: 'private detail' }) })
    }),
    (error) => error.message === 'Instagram long-lived token exchange failed.' && error.metaType === 'OAuthException'
  );
});

test('rejects malformed profile responses and missing token inputs', async () => {
  await assert.rejects(getInstagramAccountProfile(''), /required/);
  await assert.rejects(getInstagramAccountProfile('token', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ username: 'missing-id' }] }) })
  }), /invalid professional-account profile/i);
});
