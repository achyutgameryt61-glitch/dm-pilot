const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v27.0';

function graphUrl(path) {
  return new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${path.replace(/^\/+/, '')}`);
}

export function buildUnifiedLoginUrl({ appId, configId, redirectUri, state }) {
  if (!appId || !configId || !redirectUri || !state) {
    throw new Error('Meta App ID, configuration ID, redirect URI and OAuth state are required.');
  }
  const url = new URL('https://www.facebook.com/dialog/oauth');
  url.search = new URLSearchParams({
    client_id: appId,
    config_id: configId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state,
    override_default_response_type: 'true'
  });
  return url.toString();
}

export async function exchangeUnifiedLoginCode({ code, appId, appSecret, redirectUri, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!code || !appId || !appSecret || !redirectUri) throw new Error('Missing Meta OAuth exchange parameters.');
  const url = graphUrl('oauth/access_token');
  url.search = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    redirect_uri: redirectUri,
    code
  });
  const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) ,
      redirect: 'error',
      redirect: 'error'});
  const data = await response.json();
  if (!response.ok || !data.access_token) {
    const error = new Error('Meta authorization-code exchange failed.');
    error.metaType = data.error?.type || data.error?.code || 'unknown';
    throw error;
  }
  return {
    accessToken: data.access_token,
    tokenType: data.token_type || null,
    expiresIn: Number.isFinite(Number(data.expires_in)) ? Number(data.expires_in) : null
  };
}

export async function listAssignedInstagramAccounts(accessToken, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!accessToken) throw new Error('Instagram access token is required.');
  const url = graphUrl('me/assigned_instagram_accounts');
  url.search = new URLSearchParams({ fields: 'id,username', limit: '100' });
  const accounts = [];
  const seen = new Set();
  for (let page = 0; page < 100; page += 1) {
    const response = await fetchImpl(url, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(timeoutMs) ,
      redirect: 'error',
      redirect: 'error'});
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.data)) {
      const error = new Error('Meta could not list the Instagram accounts shared with this app.');
      error.metaType = data.error?.type || data.error?.code || 'unknown';
      throw error;
    }
    for (const account of data.data) {
      if (account?.id && !seen.has(String(account.id))) {
        seen.add(String(account.id));
        accounts.push({ id: String(account.id), username: account.username || null });
      }
    }
    const next = data.paging?.next;
    if (!next) return accounts;
    const nextUrl = new URL(next);
    if (nextUrl.protocol !== 'https:' || nextUrl.hostname !== 'graph.facebook.com' ||
        (nextUrl.port && nextUrl.port !== '443') || nextUrl.username || nextUrl.password ||
        nextUrl.hash || nextUrl.pathname !== `/${GRAPH_VERSION}/me/assigned_instagram_accounts`) {
      throw new Error('Meta returned an unexpected account pagination URL.');
    }
    url.href = nextUrl.href;
  }
  throw new Error('Instagram account discovery exceeded the pagination safety limit.');
}
