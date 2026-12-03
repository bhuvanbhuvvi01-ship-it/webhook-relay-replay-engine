import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Prefixed, URL-safe, sortable-enough random id, e.g. `evt_k3j9x...`. */
export function newId(prefix: string, length = 20): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return `${prefix}_${out}`;
}

/** High-entropy secret for HMAC signing (`whsec_` + 48 hex chars). */
export function newSecret(): string {
  return `whsec_${randomBytes(24).toString('hex')}`;
}
