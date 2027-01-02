import { buildMetaGraphUrl } from './meta-graph.js';

export function isWithinInstagramReplyWindow(timestamp, now = Date.now()) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return false;
  const age = now - value;
  return age >= -5 * 60 * 1000 && age <= 24 * 60 * 60 * 1000;
}

export async function sendInstagramTextMessage({
  instagramUserId, recipientId, accessToken, text,
  graphVersion = process.env.INSTAGRAM_GRAPH_VERSION || 'v27.0',
  fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!instagramUserId || !recipientId || !accessToken) {
    throw new Error('Instagram professional account ID, recipient, and Instagram User access token are required.');
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) {
    throw new Error('A non-empty Instagram reply of at most 1000 characters is required.');
  }
  const url = buildMetaGraphUrl(graphVersion, `${encodeURIComponent(String(instagramUserId))}/messages`);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json'
    },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
    body: JSON.stringify({
      recipient: { id: String(recipientId) },
      message: { text: text.trim() }
    })
  });
  const data = await response.json();
  if (!response.ok || !data.message_id) {
    const error = new Error('Meta Instagram message send failed.');
    error.providerStatus = response.status;
    error.metaCode = data.error?.code || null;
    throw error;
  }
  return {
    messageId: String(data.message_id),
    recipientId: String(data.recipient_id || recipientId)
  };
}
