import test from 'node:test';
import assert from 'node:assert/strict';
import { listManagedFacebookPages, matchPageToInstagramAccount } from '../lib/meta-pages.js';

test('discovers Page access tokens and linked Instagram account details', async () => {
  let request;
  const pages = await listManagedFacebookPages('user-token', {
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return {
        ok: true,
        json: async () => ({ data: [{
          id: 'page-1',
          name: 'My Page',
          access_token: 'page-secret',
          tasks: ['MESSAGING', 'MODERATE'],
          instagram_business_account: { id: 'ig-1', username: 'my_ig' }
        }] })
      };
    }
  });
  assert.equal(request.url.origin, 'https://graph.facebook.com');
  assert.equal(request.url.pathname.endsWith('/me/accounts'), true);
  assert.match(request.url.searchParams.get('fields'), /access_token/);
  assert.equal(request.options.headers.authorization, 'Bearer user-token');
  assert.equal(request.options.redirect, 'error');
  assert.deepEqual(pages[0], {
    id: 'page-1',
    name: 'My Page',
    accessToken: 'page-secret',
    instagramAccountId: 'ig-1',
    instagramUsername: 'my_ig',
    tasks: ['MESSAGING', 'MODERATE']
  });
  assert.equal(matchPageToInstagramAccount(pages, 'ig-1').id, 'page-1');
});

test('does not match Pages without the MESSAGING task', () => {
  assert.equal(matchPageToInstagramAccount([{
    id: 'page-1', accessToken: 'secret', instagramAccountId: 'ig-1', tasks: ['ANALYZE']
  }], 'ig-1'), null);
});

test('rejects malformed Page discovery and missing user token', async () => {
  await assert.rejects(listManagedFacebookPages('token', {
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: { code: 10 } }) })
  }), /could not list Facebook Pages/);
  await assert.rejects(listManagedFacebookPages(''), /required/);
});

test('rejects an unsafe Meta Page pagination URL before forwarding the bearer token', async () => {
  let calls = 0;
  await assert.rejects(listManagedFacebookPages('sensitive-token', {
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          data: [],
          paging: { next: 'https://user@graph.facebook.com/v27.0/me/accounts?after=cursor' }
        })
      };
    }
  }), /unexpected Page pagination URL/);
  assert.equal(calls, 1);
});
