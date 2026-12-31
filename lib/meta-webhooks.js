import { buildMetaGraphUrl } from './meta-graph.js';

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v27.0';

/**
 * Subscribe the Instagram professional account itself to Unified Login messaging webhooks.
 * The app-level Instagram messages webhook must also be configured in the Meta App Dashboard.
 */
export async function subscribeInstagramAccountToMessages(instagramUserId, accessToken, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!instagramUserId || !accessToken) throw new Error('An Instagram account ID and Unified Login access token are required.');
  const url = buildMetaGraphUrl(GRAPH_VERSION, `${encodeURIComponent(String(instagramUserId))}/subscribed_apps`);
  url.searchParams.set('subscribed_fields', 'messages,messaging_postbacks');
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error'
  });
  const data = await response.json();
  if (!response.ok || !(data.success === true || data.success === 'true')) {
    const error = new Error('Meta could not subscribe this Instagram account to messaging webhooks.');
    error.metaType = data.error?.type || data.error?.code || 'unknown';
    throw error;
  }
  return { subscribed: true };
}
