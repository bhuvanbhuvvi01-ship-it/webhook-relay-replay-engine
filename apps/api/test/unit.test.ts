import { describe, expect, it } from 'vitest';
import { backoffDelayMs, isRetryableStatus } from '../src/lib/backoff.js';
import { computeHmac, signPayload, verifySignature } from '../src/lib/signature.js';
import { assertSafeDestination, isPrivateAddress } from '../src/lib/url-guard.js';

describe('signature', () => {
  const secret = 'whsec_test';
  const body = '{"hello":"world"}';
  const now = 1_700_000_000;

  it('verifies a timestamped v1 signature', () => {
    const header = signPayload(secret, body, now);
    expect(verifySignature(secret, body, header, { now })).toEqual({ valid: true });
  });

  it('rejects a tampered body', () => {
    const header = signPayload(secret, body, now);
    expect(verifySignature(secret, body + ' ', header, { now })).toMatchObject({ valid: false, reason: 'signature mismatch' });
  });

  it('rejects the wrong secret', () => {
    const header = signPayload('whsec_other', body, now);
    expect(verifySignature(secret, body, header, { now }).valid).toBe(false);
  });

  it('rejects stale timestamps outside the tolerance window (replay protection)', () => {
    const header = signPayload(secret, body, now - 301);
    expect(verifySignature(secret, body, header, { now })).toMatchObject({ reason: 'timestamp outside tolerance' });
  });

  it('accepts any matching v1 when multiple are present (secret rotation)', () => {
    const good = computeHmac(secret, `${now}.${body}`);
    const header = `t=${now},v1=${'ab'.repeat(32)},v1=${good}`;
    expect(verifySignature(secret, body, header, { now }).valid).toBe(true);
  });

  it('accepts GitHub-style sha256= and bare hex digests', () => {
    const digest = computeHmac(secret, body);
    expect(verifySignature(secret, body, `sha256=${digest}`).valid).toBe(true);
    expect(verifySignature(secret, body, digest).valid).toBe(true);
  });

  it('rejects missing or malformed headers without throwing', () => {
    expect(verifySignature(secret, body, undefined)).toMatchObject({ reason: 'missing signature header' });
    expect(verifySignature(secret, body, 'not-hex!').valid).toBe(false);
    expect(verifySignature(secret, body, 't=abc,v1=00').valid).toBe(false);
  });
});

describe('backoff', () => {
  it('grows exponentially without jitter', () => {
    const opts = { baseMs: 1000, jitter: 0 };
    expect([1, 2, 3, 4].map((a) => backoffDelayMs(a, opts))).toEqual([1000, 2000, 4000, 8000]);
  });

  it('is capped at maxMs', () => {
    expect(backoffDelayMs(30, { baseMs: 1000, maxMs: 60_000, jitter: 0 })).toBe(60_000);
  });

  it('keeps jitter within ±jitter of the base delay', () => {
    expect(backoffDelayMs(1, { baseMs: 1000, jitter: 0.2, random: () => 0 })).toBe(800);
    expect(backoffDelayMs(1, { baseMs: 1000, jitter: 0.2, random: () => 1 })).toBe(1200);
  });

  it('classifies retryable statuses', () => {
    expect([500, 502, 503, 429, 408].every(isRetryableStatus)).toBe(true);
    expect([400, 401, 404, 410, 422].some(isRetryableStatus)).toBe(false);
  });
});

describe('url guard (SSRF protection)', () => {
  it('detects private and internal addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('blocks private targets unless explicitly allowed', async () => {
    await expect(assertSafeDestination('http://127.0.0.1:8080/hook', false)).rejects.toThrow(/private/);
    await expect(assertSafeDestination('http://169.254.169.254/latest/meta-data', false)).rejects.toThrow();
    await expect(assertSafeDestination('http://127.0.0.1:8080/hook', true)).resolves.toBeUndefined();
  });

  it('rejects non-http schemes and embedded credentials', async () => {
    await expect(assertSafeDestination('ftp://example.com', true)).rejects.toThrow(/http/);
    await expect(assertSafeDestination('https://user:pass@example.com', true)).rejects.toThrow(/credentials/);
    await expect(assertSafeDestination('not a url', true)).rejects.toThrow(/valid URL/);
  });
});
