export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  /** 0..1 — fraction of the delay that is randomised ("equal jitter"). */
  jitter?: number;
  random?: () => number;
}

/**
 * Exponential backoff with jitter. attempt is 1-based (the attempt that just failed).
 * Defaults: 10s, 20s, 40s, 80s ... capped at 1h.
 */
export function backoffDelayMs(attempt: number, opts: BackoffOptions = {}): number {
  const base = opts.baseMs ?? 10_000;
  const max = opts.maxMs ?? 60 * 60 * 1000;
  const jitter = opts.jitter ?? 0.2;
  const random = opts.random ?? Math.random;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  const spread = exp * jitter;
  return Math.round(exp - spread + random() * spread * 2);
}

/** 2xx = success. 408/425/429 and 5xx are retryable; other 4xx are permanent failures. */
export function isRetryableStatus(status: number): boolean {
  if (status >= 500) return true;
  return status === 408 || status === 425 || status === 429;
}
