import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deliveries, events } from '../src/db/schema.js';
import { verifySignature } from '../src/lib/signature.js';
import { processDelivery, recoverStaleDeliveries, type ProcessorDeps } from '../src/worker/processor.js';
import { bearer, createTestContext, register, resetState, type TestContext } from './helpers.js';

let ctx: TestContext;
let server: Server;
let baseUrl: string;
const received: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
let flakyFailuresLeft = 0;

beforeAll(async () => {
  ctx = await createTestContext();
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      received.push({ path: req.url ?? '', headers: req.headers, body });
      if (req.url === '/ok') return res.writeHead(200).end('ok');
      if (req.url === '/reject') return res.writeHead(422).end('bad payload');
      if (req.url === '/flaky') {
        if (flakyFailuresLeft > 0) {
          flakyFailuresLeft--;
          return res.writeHead(503).end('busy');
        }
        return res.writeHead(200).end('ok');
      }
      res.writeHead(500).end('boom');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await ctx.close();
});

beforeEach(async () => {
  await resetState(ctx);
  received.length = 0;
  flakyFailuresLeft = 0;
});

const deps = (): ProcessorDeps => ({
  db: ctx.handle.db,
  queue: ctx.queue,
  allowPrivateDestinations: true,
  defaultTimeoutMs: 2000,
  backoff: { baseMs: 1000, jitter: 0 },
});

/** Creates a source with one destination at `path`, sends a test event, returns ids. */
async function setup(path: string, maxAttempts = 3) {
  const admin = await register(ctx.app, 'admin@acme.io');
  const src = await ctx.app.inject({
    method: 'POST',
    url: '/api/sources',
    headers: bearer(admin.token),
    payload: { name: 'Src', slug: 'src' },
  });
  const sourceId = src.json().source.id as string;
  const dst = await ctx.app.inject({
    method: 'POST',
    url: `/api/sources/${sourceId}/destinations`,
    headers: bearer(admin.token),
    payload: { name: 'Dst', url: `${baseUrl}${path}`, maxAttempts },
  });
  const destination = dst.json().destination as { id: string; signingSecret: string };
  const sent = await ctx.app.inject({
    method: 'POST',
    url: `/api/sources/${sourceId}/test-event`,
    headers: bearer(admin.token),
    payload: { payload: { order: 'ord_1' } },
  });
  const eventId = sent.json().id as string;
  const [delivery] = await ctx.handle.db.select().from(deliveries).where(eq(deliveries.eventId, eventId));
  return { token: admin.token, eventId, deliveryId: delivery!.id, destination };
}

const getDelivery = async (id: string) =>
  (await ctx.handle.db.select().from(deliveries).where(eq(deliveries.id, id)))[0]!;
const getEvent = async (id: string) => (await ctx.handle.db.select().from(events).where(eq(events.id, id)))[0]!;

describe('delivery worker', () => {
  it('delivers with a verifiable outbound signature and marks the event delivered', async () => {
    const { eventId, deliveryId, destination } = await setup('/ok');
    expect(await ctx.queue.claimDue(10)).toEqual([deliveryId]);
    expect(await processDelivery(deps(), deliveryId)).toBe('succeeded');

    const req = received[0]!;
    expect(req.body).toBe('{"order":"ord_1"}');
    expect(req.headers['x-relay-event-id']).toBe(eventId);
    expect(req.headers['x-relay-attempt']).toBe('1');
    expect(verifySignature(destination.signingSecret, req.body, req.headers['x-relay-signature'] as string).valid).toBe(true);

    const d = await getDelivery(deliveryId);
    expect(d).toMatchObject({ status: 'SUCCEEDED', attemptCount: 1 });
    expect((await getEvent(eventId)).status).toBe('DELIVERED');
  });

  it('retries 5xx with exponential backoff, then succeeds', async () => {
    flakyFailuresLeft = 2;
    const { deliveryId, eventId } = await setup('/flaky', 5);
    const before = Date.now();
    expect(await processDelivery(deps(), deliveryId)).toBe('retry_scheduled');
    let d = await getDelivery(deliveryId);
    expect(d.status).toBe('PENDING');
    expect(d.lastError).toBe('HTTP 503');
    expect(d.nextAttemptAt!.getTime() - before).toBeGreaterThanOrEqual(1000);

    // Not due yet → nothing claimable; once due, the queue hands it back.
    await ctx.queue.claimDue(10); // drain the initial scheduling entry
    expect(await ctx.queue.claimDue(10, Date.now())).toEqual([]);
    expect(await ctx.queue.claimDue(10, Date.now() + 60_000)).toEqual([deliveryId]);

    expect(await processDelivery(deps(), deliveryId)).toBe('retry_scheduled');
    d = await getDelivery(deliveryId);
    expect(d.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(1500); // 2nd backoff = 2s
    expect(await processDelivery(deps(), deliveryId)).toBe('succeeded');
    expect((await getDelivery(deliveryId)).attemptCount).toBe(3);
    expect((await getEvent(eventId)).status).toBe('DELIVERED');
  });

  it('dead-letters after maxAttempts and can be retried from the DLQ', async () => {
    const { deliveryId, eventId, token } = await setup('/boom', 2);
    expect(await processDelivery(deps(), deliveryId)).toBe('retry_scheduled');
    expect(await processDelivery(deps(), deliveryId)).toBe('dead');
    expect((await getEvent(eventId)).status).toBe('FAILED');

    const dlq = await ctx.app.inject({ method: 'GET', url: '/api/deliveries?status=DEAD', headers: bearer(token) });
    expect(dlq.json().data.map((d: { id: string }) => d.id)).toEqual([deliveryId]);

    const detail = await ctx.app.inject({ method: 'GET', url: `/api/events/${eventId}`, headers: bearer(token) });
    expect(detail.json().deliveries[0].attempts).toHaveLength(2);

    await ctx.queue.clear();
    const retry = await ctx.app.inject({ method: 'POST', url: `/api/deliveries/${deliveryId}/retry`, headers: bearer(token) });
    expect(retry.statusCode).toBe(202);
    expect(await getDelivery(deliveryId)).toMatchObject({ status: 'PENDING', attemptCount: 0 });
    expect(await ctx.queue.claimDue(10)).toEqual([deliveryId]);

    const again = await ctx.app.inject({ method: 'POST', url: `/api/deliveries/${deliveryId}/retry`, headers: bearer(token) });
    expect(again.statusCode).toBe(404);
  });

  it('treats non-retryable 4xx as permanent failures', async () => {
    const { deliveryId } = await setup('/reject', 5);
    expect(await processDelivery(deps(), deliveryId)).toBe('dead');
    expect(await getDelivery(deliveryId)).toMatchObject({ status: 'DEAD', attemptCount: 1, lastError: 'HTTP 422' });
  });

  it('never processes the same delivery twice concurrently', async () => {
    const { deliveryId } = await setup('/ok');
    const outcomes = await Promise.all([processDelivery(deps(), deliveryId), processDelivery(deps(), deliveryId)]);
    expect(outcomes.sort()).toEqual(['skipped', 'succeeded']);
    expect(received).toHaveLength(1);
  });

  it('recovers due deliveries lost from Redis and releases stuck in-flight ones', async () => {
    const { deliveryId } = await setup('/ok');
    await ctx.queue.clear();
    expect(await recoverStaleDeliveries(ctx.handle.db, ctx.queue)).toMatchObject({ requeued: 1 });
    expect(await ctx.queue.claimDue(10)).toEqual([deliveryId]);

    await ctx.handle.db
      .update(deliveries)
      .set({ status: 'IN_FLIGHT', nextAttemptAt: new Date(Date.now() - 10 * 60 * 1000) })
      .where(eq(deliveries.id, deliveryId));
    expect(await recoverStaleDeliveries(ctx.handle.db, ctx.queue)).toMatchObject({ released: 1 });
    expect((await getDelivery(deliveryId)).status).toBe('PENDING');
  });
});
