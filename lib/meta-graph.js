export function validateMetaGraphVersion(version) {
  if (typeof version !== 'string' || !/^v\d+\.\d+$/.test(version)) {
    throw new Error('Invalid Meta Graph API version.');
  }
  return version;
}

export function buildMetaGraphUrl(version, path) {
  const safeVersion = validateMetaGraphVersion(version);
  if (typeof path !== 'string' || !path || path.startsWith('/') ||
      path.includes('?') || path.includes('#') || path.includes('\\') ||
      /[\u0000-\u0020\u007f]/.test(path) ||
      path.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('Invalid Meta Graph API path.');
  }
  return new URL('https://graph.instagram.com/' + safeVersion + '/' + path);
}
