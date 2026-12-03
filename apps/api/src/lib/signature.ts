import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signature format (Stripe-style): `t=<unix seconds>,v1=<hex hmac>` where the
 * HMAC-SHA256 is computed over `${t}.${rawBody}`. Binding the timestamp into the
 * MAC prevents replaying a captured request outside the tolerance window.
 *
 * A bare hex digest (`<hex>` or `sha256=<hex>`, GitHub-style, HMAC over the raw
 * body) is also accepted for providers that do not send a timestamp.
 */
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function computeHmac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

export function signPayload(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${computeHmac(secret, `${timestamp}.${body}`)}`;
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}

export type VerifyResult = { valid: true } | { valid: false; reason: string };

export function verifySignature(
  secret: string,
  body: string,
  header: string | undefined,
  options: { toleranceSeconds?: number; now?: number } = {},
): VerifyResult {
  if (!header) return { valid: false, reason: 'missing signature header' };
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const value = header.trim();

  if (value.includes('t=') && value.includes('v1=')) {
    const parts = new Map<string, string[]>();
    for (const piece of value.split(',')) {
      const idx = piece.indexOf('=');
      if (idx <= 0) continue;
      const k = piece.slice(0, idx).trim();
      const v = piece.slice(idx + 1).trim();
      parts.set(k, [...(parts.get(k) ?? []), v]);
    }
    const t = Number(parts.get('t')?.[0]);
    if (!Number.isInteger(t)) return { valid: false, reason: 'malformed timestamp' };
    if (Math.abs(now - t) > tolerance) return { valid: false, reason: 'timestamp outside tolerance' };
    const expected = computeHmac(secret, `${t}.${body}`);
    const candidates = parts.get('v1') ?? [];
    return candidates.some((c) => safeEqualHex(c, expected))
      ? { valid: true }
      : { valid: false, reason: 'signature mismatch' };
  }

  const digest = value.startsWith('sha256=') ? value.slice('sha256='.length) : value;
  return safeEqualHex(digest, computeHmac(secret, body))
    ? { valid: true }
    : { valid: false, reason: 'signature mismatch' };
}
