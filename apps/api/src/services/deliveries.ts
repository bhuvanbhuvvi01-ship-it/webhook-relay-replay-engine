import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { deliveries, destinations, events, type EventStatus } from '../db/schema.js';
import type { DeliveryQueue } from '../lib/queue.js';

/** A database handle or an open transaction. */
export type DbOrTx = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Creates one PENDING delivery per active destination of the event's source.
 * Callers enqueue the returned ids after their transaction commits.
 */
export async function createDeliveriesForEvent(db: DbOrTx, eventId: string, sourceId: string): Promise<string[]> {
  const targets = await db
    .select({ id: destinations.id, maxAttempts: destinations.maxAttempts })
    .from(destinations)
    .where(and(eq(destinations.sourceId, sourceId), eq(destinations.isActive, true)));
  if (targets.length === 0) return [];
  const now = new Date();
  const rows = await db
    .insert(deliveries)
    .values(targets.map((t) => ({ eventId, destinationId: t.id, maxAttempts: t.maxAttempts, nextAttemptAt: now })))
    .returning({ id: deliveries.id });
  return rows.map((r) => r.id);
}

/**
 * Replays an event: creates fresh deliveries (attempt counter reset) to either the
 * given destinations or all active destinations of the source.
 */
export async function replayEvent(
  db: Database,
  queue: DeliveryQueue,
  eventId: string,
  sourceId: string,
  destinationIds?: string[],
): Promise<string[]> {
  const filters = [eq(destinations.sourceId, sourceId)];
  if (destinationIds && destinationIds.length > 0) filters.push(inArray(destinations.id, destinationIds));
  else filters.push(eq(destinations.isActive, true));
  const targets = await db
    .select({ id: destinations.id, maxAttempts: destinations.maxAttempts })
    .from(destinations)
    .where(and(...filters));
  if (targets.length === 0) return [];
  const now = new Date();
  const rows = await db
    .insert(deliveries)
    .values(
      targets.map((t) => ({
        eventId,
        destinationId: t.id,
        maxAttempts: t.maxAttempts,
        nextAttemptAt: now,
        isReplay: true,
      })),
    )
    .returning({ id: deliveries.id });
  await db.update(events).set({ status: 'RECEIVED' }).where(eq(events.id, eventId));
  await queue.scheduleMany(rows.map((r) => ({ id: r.id, dueAt: now })));
  return rows.map((r) => r.id);
}

/** Retries a dead-lettered delivery in place: resets its attempt budget and re-queues it. */
export async function retryDeadDelivery(db: Database, queue: DeliveryQueue, deliveryId: string): Promise<boolean> {
  const now = new Date();
  const [row] = await db
    .update(deliveries)
    .set({ status: 'PENDING', attemptCount: 0, nextAttemptAt: now, completedAt: null, lastError: null })
    .where(and(eq(deliveries.id, deliveryId), eq(deliveries.status, 'DEAD')))
    .returning({ id: deliveries.id, eventId: deliveries.eventId });
  if (!row) return false;
  await db.update(events).set({ status: 'RECEIVED' }).where(eq(events.id, row.eventId));
  await queue.schedule(row.id, now);
  return true;
}

/**
 * Derives the event's aggregate status from the latest delivery per destination:
 * all succeeded → DELIVERED, all dead → FAILED, mixed terminal → PARTIAL, else RECEIVED.
 */
export async function refreshEventStatus(db: Database, eventId: string): Promise<EventStatus> {
  const result = await db.execute<{ status: string }>(sql`
    SELECT DISTINCT ON (destination_id) status
    FROM deliveries
    WHERE event_id = ${eventId}
    ORDER BY destination_id, created_at DESC
  `);
  const statuses = result.rows.map((r) => r.status);
  let status: EventStatus = 'RECEIVED';
  if (statuses.length > 0 && statuses.every((s) => s === 'SUCCEEDED' || s === 'DEAD')) {
    if (statuses.every((s) => s === 'SUCCEEDED')) status = 'DELIVERED';
    else if (statuses.every((s) => s === 'DEAD')) status = 'FAILED';
    else status = 'PARTIAL';
  }
  await db.update(events).set({ status }).where(eq(events.id, eventId));
  return status;
}
