import { buildMetaGraphUrl } from './meta-graph.js';

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v27.0';

function graphUrl(path) {
  return buildMetaGraphUrl(GRAPH_VERSION, path.replace(/^\/+/, ''));
}

export async function listManagedFacebookPages(userAccessToken, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!userAccessToken) throw new Error('Meta user access token is required.');
  const url = graphUrl('me/accounts');
  url.search = new URLSearchParams({
    fields: 'id,name,access_token,tasks,instagram_business_account{id,username}',
    limit: '100'
  });
  const pages = [];
  const seen = new Set();
  for (let page = 0; page < 100; page += 1) {
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${userAccessToken}` },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error'
    });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.data)) {
      const error = new Error('Meta could not list Facebook Pages available to this login.');
      error.metaType = data.error?.type || data.error?.code || 'unknown';
      throw error;
    }
    for (const item of data.data) {
      const id = item?.id ? String(item.id) : null;
      const igId = item?.instagram_business_account?.id ? String(item.instagram_business_account.id) : null;
      if (!id || !igId || !item.access_token || seen.has(id)) continue;
      seen.add(id);
      pages.push({
        id,
        name: item.name || null,
        accessToken: String(item.access_token),
        instagramAccountId: igId,
        instagramUsername: item.instagram_business_account.username || null,
        tasks: Array.isArray(item.tasks) ? item.tasks.map(String) : []
      });
    }
    const next = data.paging?.next;
    if (!next) return pages;
    const nextUrl = new URL(next);
    if (nextUrl.protocol !== 'https:' || nextUrl.hostname !== 'graph.facebook.com' ||
        (nextUrl.port && nextUrl.port !== '443') || nextUrl.username || nextUrl.password ||
        nextUrl.hash || nextUrl.pathname !== `/${GRAPH_VERSION}/me/accounts`) {
      throw new Error('Meta returned an unexpected Page pagination URL.');
    }
    url.href = nextUrl.href;
  }
  throw new Error('Facebook Page discovery exceeded the pagination safety limit.');
}

export function matchPageToInstagramAccount(pages, instagramAccountId) {
  const id = String(instagramAccountId);
  return (Array.isArray(pages) ? pages : []).find((page) =>
    page.instagramAccountId === id &&
    page.accessToken &&
    page.id &&
    Array.isArray(page.tasks) &&
    page.tasks.includes('MESSAGING')
  ) || null;
}
