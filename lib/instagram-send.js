const DEFAULT_GRAPH_HOST = process.env.META_MESSAGING_GRAPH_HOST || 'graph.instagram.com';

export function isWithinInstagramReplyWindow(timestamp, now = Date.now()) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return false;
  const age = now - value;
  return age >= -5 * 60 * 1000 && age <= 24 * 60 * 60 * 1000;
}

export async function sendInstagramTextMessage({
  instagramAccountId,
  recipientId,
  accessToken,
  text,
  graphVersion = process.env.META_GRAPH_VERSION || 'v27.0',
  graphHost = DEFAULT_GRAPH_HOST,
  fetchImpl = fetch
}) {
  if (!instagramAccountId || !recipientId || !accessToken) {
    throw new Error('Instagram account, recipient, and access token are required.');
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) {
    throw new Error('A non-empty Instagram reply of at most 1000 characters is required.');
  }
  if (!/^[a-z0-9.-]+$/i.test(graphHost)) throw new Error('Invalid Meta Graph API host.');
  const url = new URL(`https://${graphHost}/${graphVersion}/${encodeURIComponent(instagramAccountId)}/messages`);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json'
    },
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
