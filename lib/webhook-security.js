import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!Buffer.isBuffer(rawBody) || !appSecret || typeof signatureHeader !== 'string') return false;
  if (!/^sha256=[a-f0-9]{64}$/i.test(signatureHeader)) return false;
  const received = Buffer.from(signatureHeader.slice(7), 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return received.length === expected.length && timingSafeEqual(received, expected);
}
