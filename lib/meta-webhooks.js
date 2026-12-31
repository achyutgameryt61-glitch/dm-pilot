import { buildMetaGraphUrl } from './meta-graph.js';

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v27.0';

/**
 * Install the app on the linked Facebook Page for Instagram messaging events.
 * The app-level Webhooks product must also have its Instagram messages field
 * configured in the Meta App Dashboard.
 */
export async function subscribePageToInstagramMessages(pageId, pageAccessToken, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!pageId || !pageAccessToken) throw new Error('A Page ID and Page access token are required.');
  const url = buildMetaGraphUrl(GRAPH_VERSION, `${encodeURIComponent(String(pageId))}/subscribed_apps`);
  url.searchParams.set('subscribed_fields', 'messages');
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${pageAccessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await response.json();
  if (!response.ok || !(data.success === true || data.success === 'true')) {
    const error = new Error('Meta could not subscribe the Page to Instagram messaging webhooks.');
    error.metaType = data.error?.type || data.error?.code || 'unknown';
    throw error;
  }
  return { subscribed: true };
}
