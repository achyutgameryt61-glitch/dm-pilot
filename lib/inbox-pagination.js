const MAX_POSTGRES_BIGINT = 9223372036854775807n;

export function normalizeInboxCursor(value) {
  if (value === null || value === undefined || value === '') return null;
  const cursor = String(value);
  if (!/^[1-9]\d*$/.test(cursor) || cursor.length > 19 || BigInt(cursor) > MAX_POSTGRES_BIGINT) {
    throw new Error('Inbox cursor must be a positive database ID.');
  }
  return cursor;
}

export function isValidInboxCursor(value) {
  try {
    normalizeInboxCursor(value);
    return true;
  } catch {
    return false;
  }
}


/**
 * Build an exact cursor page from a query that fetches one extra row.
 * The extra row determines hasMore without showing a redundant Load older action.
 */
export function buildInboxPage(rows, limit = 50) {
  const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 50));
  const source = Array.isArray(rows) ? rows : [];
  const hasMore = source.length > safeLimit;
  const messages = source.slice(0, safeLimit);
  return {
    messages,
    hasMore,
    nextCursor: hasMore && messages.length ? String(messages[messages.length - 1].id) : null
  };
}
