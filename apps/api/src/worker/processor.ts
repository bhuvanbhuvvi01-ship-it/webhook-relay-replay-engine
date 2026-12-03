import { and, eq, lte, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { attempts, deliveries, destinations, events } from '../db/schema.js';
import { backoffDelayMs, isRetryableStatus, type BackoffOptions } from '../lib/backoff.js';
import type { DeliveryQueue } from '../lib/queue.js';
import { signPayload } from '../lib/signature.js';
import { assertSafeDestination } from '../lib/url-guard.js';
import { refreshEventStatus } from '../services/deliveries.js';

export interface ProcessorDeps {
  db: Database;
  queue: DeliveryQueue;
  allowPrivateDestinations: boolean;
  defaultTimeoutMs: number;
  backoff?: BackoffOptions;
  fetchImpl?: typeof fetch;
}

export type ProcessOutcome = 'succeeded' | 'retry_scheduled' | 'dead' | 'skipped';

const MAX_STORED_RESPONSE = 4096;
/** Headers that must not be forwarded verbatim to destinations. */
const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'proxy-authorization',
  'authorization',
  'cookie',
  'expect',
  'te',
  'trailer',
]);

export async function processDelivery(deps: ProcessorDeps, deliveryId: string): Promise<ProcessOutcome> {
  const { db } = deps;

  // Claim: only one worker may move a delivery from PENDING to IN_FLIGHT.
  // While IN_FLIGHT, next_attempt_at records the claim time (used by crash recovery).
  const [claimed] = await db
    .update(deliveries)
    .set({ status: 'IN_FLIGHT', attemptCount: sql`${deliveries.attemptCount} + 1`, nextAttemptAt: new Date() })
    .where(and(eq(deliveries.id, deliveryId), eq(deliveries.status, 'PENDING')))
    .returning();
  if (!claimed) return 'skipped';

  const [row] = await db
    .select({ event: events, destination: destinations })
    .from(deliveries)
    .innerJoin(events, eq(deliveries.eventId, events.id))
    .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
    .where(eq(deliveries.id, deliveryId));
  if (!row) return 'skipped';
  const { event, destination } = row;

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = destination.timeoutMs || deps.defaultTimeoutMs;
  const started = performance.now();
  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;
  let retryable = true;

  try {
    await assertSafeDestination(destination.url, deps.allowPrivateDestinations);
    const forwarded: Record<string, string> = {};
    for (const [k, v] of Object.entries(event.headers)) {
      const key = k.toLowerCase();
      if (!HOP_BY_HOP.has(key) && !key.startsWith('x-forwarded-')) forwarded[key] = v;
    }
    const res = await fetchImpl(destination.url, {
      method: 'POST',
      headers: {
        ...forwarded,
        'content-type': event.contentType ?? 'application/json',
        'user-agent': 'WebhookRelay/1.0',
        'x-relay-event-id': event.id,
        'x-relay-delivery-id': claimed.id,
        'x-relay-attempt': String(claimed.attemptCount),
        'x-relay-signature': signPayload(destination.signingSecret, event.body),
      },
      body: event.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    responseStatus = res.status;
    responseBody = (await res.text()).slice(0, MAX_STORED_RESPONSE);
    if (res.status < 200 || res.status >= 300) {
      error = `HTTP ${res.status}`;
      retryable = isRetryableStatus(res.status);
    }
  } catch (err) {
    const e = err as Error;
    error = e.name === 'TimeoutError' ? `Timed out after ${timeoutMs}ms` : e.message || 'Request failed';
    if (e.message?.startsWith('Destination URL')) retryable = false;
  }

  const durationMs = Math.round(performance.now() - started);
  await db.insert(attempts).values({
    deliveryId: claimed.id,
    attemptNumber: claimed.attemptCount,
    responseStatus,
    responseBody,
    error,
    durationMs,
  });

  let outcome: ProcessOutcome;
  if (!error) {
    await db
      .update(deliveries)
      .set({ status: 'SUCCEEDED', completedAt: new Date(), nextAttemptAt: null, lastError: null })
      .where(eq(deliveries.id, claimed.id));
    outcome = 'succeeded';
  } else if (!retryable || claimed.attemptCount >= claimed.maxAttempts) {
    await db
      .update(deliveries)
      .set({ status: 'DEAD', completedAt: new Date(), nextAttemptAt: null, lastError: error })
      .where(eq(deliveries.id, claimed.id));
    outcome = 'dead';
  } else {
    const nextAttemptAt = new Date(Date.now() + backoffDelayMs(claimed.attemptCount, deps.backoff));
    await db
      .update(deliveries)
      .set({ status: 'PENDING', nextAttemptAt, lastError: error })
      .where(eq(deliveries.id, claimed.id));
    await deps.queue.schedule(claimed.id, nextAttemptAt);
    outcome = 'retry_scheduled';
  }

  await refreshEventStatus(db, event.id);
  return outcome;
}

/**
 * Crash recovery: re-enqueue due PENDING deliveries (e.g. if Redis was flushed) and
 * release IN_FLIGHT deliveries whose worker died mid-request.
 */
export async function recoverStaleDeliveries(
  db: Database,
  queue: DeliveryQueue,
  stuckAfterMs = 5 * 60 * 1000,
): Promise<{ requeued: number; released: number }> {
  const stuckBefore = new Date(Date.now() - stuckAfterMs);
  const released = await db
    .update(deliveries)
    .set({ status: 'PENDING', nextAttemptAt: new Date() })
    .where(and(eq(deliveries.status, 'IN_FLIGHT'), lte(deliveries.nextAttemptAt, stuckBefore)))
    .returning({ id: deliveries.id });

  const due = await db
    .select({ id: deliveries.id, nextAttemptAt: deliveries.nextAttemptAt })
    .from(deliveries)
    .where(and(eq(deliveries.status, 'PENDING'), lte(deliveries.nextAttemptAt, new Date())))
    .limit(1000);
  await queue.scheduleMany(due.map((d) => ({ id: d.id, dueAt: d.nextAttemptAt ?? new Date() })));
  return { requeued: due.length, released: released.length };
}
