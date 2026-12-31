import { buildMetaGraphUrl } from './meta-graph.js';

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v27.0';
const SCOPES = ['instagram_business_basic', 'instagram_business_manage_messages'];

export function buildUnifiedLoginUrl({ appId, redirectUri, state }) {
  if (!appId || !redirectUri || !state) {
    throw new Error('Instagram App ID, redirect URI and OAuth state are required.');
  }
  const url = new URL('https://www.instagram.com/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(','),
    state,
    enable_fb_login: '0',
    force_authentication: '1'
  });
  return url.toString();
}

async function readJson(response, failureMessage) {
  const data = await response.json();
  if (!response.ok || data.error || data.error_type) {
    const error = new Error(failureMessage);
    error.metaType = data.error?.type || data.error_type || data.error?.code || 'unknown';
    throw error;
  }
  return data;
}

export async function exchangeUnifiedLoginCode({ code, appId, appSecret, redirectUri, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!code || !appId || !appSecret || !redirectUri) throw new Error('Missing Instagram OAuth exchange parameters.');
  const response = await fetchImpl('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: appId,
      client_secret: appSecret,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      code
    }),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const shortLived = await readJson(response, 'Instagram authorization-code exchange failed.');
  if (!shortLived.access_token) throw new Error('Instagram authorization-code exchange returned no access token.');

  const longUrl = new URL('https://graph.instagram.com/access_token');
  longUrl.search = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: appSecret,
    access_token: shortLived.access_token
  });
  const longResponse = await fetchImpl(longUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const longLived = await readJson(longResponse, 'Instagram long-lived token exchange failed.');
  if (!longLived.access_token) throw new Error('Instagram long-lived token exchange returned no access token.');
  return {
    accessToken: longLived.access_token,
    tokenType: longLived.token_type || 'bearer',
    expiresIn: Number.isFinite(Number(longLived.expires_in)) ? Number(longLived.expires_in) : 5184000
  };
}

export async function listAssignedInstagramAccounts(accessToken, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!accessToken) throw new Error('Instagram access token is required.');
  const url = buildMetaGraphUrl(GRAPH_VERSION, 'me');
  url.search = new URLSearchParams({ fields: 'user_id,username' });
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await readJson(response, 'Instagram could not identify the account authorized for this app.');
  const id = data.user_id || data.id;
  if (!id) throw new Error('Instagram profile response did not include a professional account ID.');
  return [{ id: String(id), username: data.username || null }];
}
