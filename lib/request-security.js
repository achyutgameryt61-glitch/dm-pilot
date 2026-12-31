export function isSameOriginRequest({ origin, secFetchSite, expectedOrigin }) {
  if (typeof origin !== 'string' || !origin || typeof expectedOrigin !== 'string' || !expectedOrigin) return false;
  if (secFetchSite && !['same-origin', 'none'].includes(secFetchSite)) return false;
  try {
    const actual = new URL(origin);
    const expected = new URL(expectedOrigin);
    if (!['http:', 'https:'].includes(actual.protocol)) return false;
    return actual.origin === expected.origin;
  } catch {
    return false;
  }
}
