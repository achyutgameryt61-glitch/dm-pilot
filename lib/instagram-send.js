  if (!/^v\d+\.\d+$/.test(graphVersion)) throw new Error('Invalid Meta Graph API version.');
const DEFAULT_GRAPH_HOST = process.env.META_MESSAGING_GRAPH_HOST || 'graph.facebook.com';

export function isWithinInstagramReplyWindow(timestamp, now = Date.now()) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return false;
  const age = now - value;
  return age >= -5 * 60 * 1000 && age <= 24 * 60 * 60 * 1000;
}

export async function sendInstagramTextMessage({
  pageId, recipientId, pageAccessToken, text,
  graphVersion = process.env.META_GRAPH_VERSION || 'v27.0',
  graphHost = DEFAULT_GRAPH_HOST, fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!pageId || !recipientId || !pageAccessToken) {
    throw new Error('Linked Facebook Page, recipient, and Page access token are required.');
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) {
    throw new Error('A non-empty Instagram reply of at most 1000 characters is required.');
  }
  if (!/^v\d+\.\d+$/.test(graphVersion)) throw new Error('Invalid Meta Graph API version.');
  if (!/^v\\d+\\.\\d+$/.test(graphVersion)) throw new Error('Invalid Meta Graph API version.');
  const url = new URL(`https://${graphHost}/${graphVersion}/${encodeURIComponent(pageId)}/messages`);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${pageAccessToken}`,
      'content-type': 'application/json'
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      recipient: { id: String(recipientId) },
      messaging_type: 'RESPONSE',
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
