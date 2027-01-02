import { timingSafeEqual } from 'node:crypto';

/**
 * Validate Meta's webhook subscription handshake.
 * A missing server token must never authenticate a request.
 */
export function getVerifiedWebhookChallenge({ mode, token, challenge, verifyToken }) {
  if (mode !== 'subscribe' ||
      typeof verifyToken !== 'string' || verifyToken.length === 0 ||
      typeof token !== 'string' ||
      typeof challenge !== 'string' || !/^[0-9]{1,256}$/.test(challenge)) {
    return null;
  }

  const received = Buffer.from(token, 'utf8');
  const expected = Buffer.from(verifyToken, 'utf8');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return null;
  }
  return challenge;
}
