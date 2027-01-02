import { buildMetaGraphUrl } from './meta-graph.js';

const GRAPH_VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v27.0';
const DEFAULT_SCOPES = ['instagram_business_basic', 'instagram_business_manage_messages'];

function normalizeOAuthError(data, fallback) {
  const error = new Error(fallback);
  error.metaType = data?.error_type || data?.error?.type || data?.error?.code || data?.code || 'unknown';
  throw error;
}

function normalizeTokenResponse(data, fallback) {
  const value = Array.isArray(data?.data) ? data.data[0] : data?.data || data;
  if (!value || typeof value.access_token !== 'string' || !value.access_token ||
      !Number.isFinite(Number(value.expires_in)) || Number(value.expires_in) <= 0) {
    normalizeOAuthError(data, fallback);
  }
  return {
    accessToken: value.access_token,
    tokenType: value.token_type || 'bearer',
    expiresIn: Number(value.expires_in)
  };
}

export function buildInstagramLoginUrl({ appId, redirectUri, state, scopes = DEFAULT_SCOPES }) {
  if (!appId || !redirectUri || !state || !Array.isArray(scopes) ||
      !scopes.length || scopes.some((scope) => typeof scope !== 'string' || !/^[a-z_]+$/.test(scope))) {
    throw new Error('Instagram App ID, redirect URI, OAuth state, and valid permissions are required.');
  }
  const url = new URL('https://www.instagram.com/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: String(appId),
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(','),
    state,
    enable_fb_login: 'false'
  });
  return url.toString();
}

export async function exchangeInstagramAuthorizationCode({
  code, appId, appSecret, redirectUri, fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!code || !appId || !appSecret || !redirectUri) {
    throw new Error('Missing Instagram authorization-code exchange parameters.');
  }
  const body = new FormData();
  body.append('client_id', String(appId));
  body.append('client_secret', appSecret);
  body.append('grant_type', 'authorization_code');
  body.append('redirect_uri', redirectUri);
  body.append('code', code);

  const response = await fetchImpl('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await response.json();
  if (!response.ok) normalizeOAuthError(data, 'Instagram authorization-code exchange failed.');
  const value = Array.isArray(data?.data) ? data.data[0] : data?.data || data;
  if (typeof value?.access_token !== 'string' || !value.access_token ||
      (value.user_id === undefined && value.id === undefined)) {
    normalizeOAuthError(data, 'Instagram authorization-code exchange returned an invalid response.');
  }
  // The OAuth exchange user_id is not used as the canonical IG_ID. Resolve
  // the professional account identity from /me?fields=user_id,username.
  return {
    accessToken: value.access_token,
    permissions: Array.isArray(value.permissions)
      ? value.permissions.map(String)
      : typeof value.permissions === 'string'
        ? value.permissions.split(',').map((entry) => entry.trim()).filter(Boolean)
        : []
  };
}

export async function exchangeShortLivedInstagramToken({
  accessToken, appSecret, fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!accessToken || !appSecret) throw new Error('A short-lived Instagram token and app secret are required.');
  const url = buildMetaGraphUrl(GRAPH_VERSION, 'access_token');
  url.search = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: appSecret,
    access_token: accessToken
  });
  const response = await fetchImpl(url, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await response.json();
  if (!response.ok) normalizeOAuthError(data, 'Instagram long-lived token exchange failed.');
  return normalizeTokenResponse(data, 'Instagram long-lived token exchange returned an invalid response.');
}

export async function refreshInstagramLongLivedToken({
  accessToken, fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!accessToken) throw new Error('An Instagram long-lived access token is required for refresh.');
  const url = buildMetaGraphUrl(GRAPH_VERSION, 'refresh_access_token');
  url.search = new URLSearchParams({
    grant_type: 'ig_refresh_token',
    access_token: accessToken
  });
  const response = await fetchImpl(url, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await response.json();
  if (!response.ok) normalizeOAuthError(data, 'Instagram long-lived token refresh failed.');
  return normalizeTokenResponse(data, 'Instagram token refresh returned an invalid response.');
}

export async function getInstagramAccountProfile(accessToken, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!accessToken) throw new Error('An Instagram User access token is required.');
  const url = buildMetaGraphUrl(GRAPH_VERSION, 'me');
  url.searchParams.set('fields', 'user_id,username,account_type');
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await response.json();
  if (!response.ok) normalizeOAuthError(data, 'Instagram could not load the connected professional account.');
  const value = Array.isArray(data?.data) ? data.data[0] : data?.data || data;
  const instagramUserId = value?.user_id;
  if (instagramUserId === undefined || instagramUserId === null || String(instagramUserId).trim() === '') {
    normalizeOAuthError(data, 'Instagram returned an invalid professional-account profile.');
  }
  return {
    id: String(instagramUserId),
    username: typeof value.username === 'string' ? value.username : null,
    accountType: typeof value.account_type === 'string' ? value.account_type : null
  };
}
