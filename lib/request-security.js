import { timingSafeEqual } from 'node:crypto';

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
  if (!isValidAppOrigin(expectedOrigin)) return false;
  if (secFetchSite && !['same-origin', 'none'].includes(secFetchSite)) return false;

  // Browsers commonly omit Origin on same-origin GET/HEAD fetches but still
  // provide the browser-controlled Sec-Fetch-Site metadata header.
  if ((typeof origin !== 'string' || !origin) && secFetchSite === 'same-origin') {
    return true;
  }
  if (typeof origin !== 'string' || !origin) return false;

  try {
    const actual = new URL(origin);
    const expected = new URL(expectedOrigin);
    // The browser Origin header is an origin tuple, never a URL with a path,
    // credentials, query, fragment, or trailing slash.
    if (!['http:', 'https:'].includes(actual.protocol)) return false;
    if (actual.username || actual.password || actual.pathname !== '/' ||
        actual.search || actual.hash || origin !== actual.origin) return false;
    return actual.origin === expected.origin;
  } catch {
    return false;
  }
}


export function isValidMetaRedirectUri(value, appOrigin) {
  if (!isValidAppOrigin(appOrigin) || typeof value !== 'string') return false;
  const origin = new URL(appOrigin).origin;
  return value === `${origin}/auth/meta/callback`;
}

export function isValidOAuthState(expectedState, returnedState) {
  if (typeof expectedState !== 'string' || typeof returnedState !== 'string') return false;
  if (!/^[a-f0-9]{64}$/.test(expectedState) || !/^[a-f0-9]{64}$/.test(returnedState)) {
    return false;
  }
  const expected = Buffer.from(expectedState, 'hex');
  const returned = Buffer.from(returnedState, 'hex');
  return expected.length === returned.length && timingSafeEqual(expected, returned);
}

export function requireMetaAuthorizationCode(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 4096 ||
      /[\\r\\n\\0]/.test(value)) {
    const error = new TypeError('Meta authorization code is missing or malformed.');
    error.code = 'INVALID_META_AUTHORIZATION_CODE';
    throw error;
  }
  return value;
}
