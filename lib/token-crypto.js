import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function getKey(keyHex = process.env.TOKEN_ENCRYPTION_KEY) {
  if (!keyHex || !/^[a-f0-9]{64}$/i.test(keyHex)) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be a 64-character hexadecimal 32-byte key.');
  }
  return Buffer.from(keyHex, 'hex');
}

export function encryptToken(token, keyHex) {
  if (typeof token !== 'string' || token.length === 0) throw new Error('Token must be a non-empty string.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getKey(keyHex), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {
    version: 1,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };
}

export function decryptToken(payload, keyHex) {
  if (!payload || payload.version !== 1 || payload.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported encrypted token format.');
  }
  const decipher = createDecipheriv('aes-256-gcm', getKey(keyHex), Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
}
