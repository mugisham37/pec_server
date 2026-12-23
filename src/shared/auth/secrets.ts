import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export const hmac = (key: string, value: string) => createHmac('sha256', key).update(value).digest('base64url');

const derive = (key: string, use: string) => Buffer.from(hkdfSync('sha256', key, '', use, 32));

// shortcut: single key, no key id in the ciphertext; add one before the first PII_KEY rotation.
export function encrypt(key: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(key, 'pii'), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

export function decrypt(key: string, sealed: string): string {
  const raw = Buffer.from(sealed, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', derive(key, 'pii'), raw.subarray(0, 12));
  cipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString('utf8');
}

export const blindIndex = (key: string, value: string) => createHmac('sha256', derive(key, 'bidx')).update(value).digest('hex');
