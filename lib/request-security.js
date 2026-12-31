export function isValidAppOrigin(value, { requireHttps = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (requireHttps && url.protocol !== 'https:') return false;
    if (url.username || url.password || url.search || url.hash) return false;
    return url.pathname === '/' && (value === url.origin || value === `${url.origin}/`);
  } catch {
    return false;
  }
}

export function isSameOriginRequest({ origin, secFetchSite, expectedOrigin }) {
  if (typeof origin !== 'string' || !origin || !isValidAppOrigin(expectedOrigin)) return false;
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
