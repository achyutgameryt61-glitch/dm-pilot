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
