import { and, asc, count, desc, eq, gte, ilike, inArray, lt, or, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { attempts, deliveries, destinations, events, sources } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { replayEvent } from '../services/deliveries.js';
import { IdParams } from './sources.js';

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  sourceId: z.string().max(64).optional(),
  status: z.enum(['RECEIVED', 'DELIVERED', 'PARTIAL', 'FAILED']).optional(),
  q: z.string().trim().max(200).optional(),
  since: z.coerce.date().optional(),
  until: z.coerce.date().optional(),
});

const ReplayBody = z
  .object({ destinationIds: z.array(z.string().min(1).max(64)).max(50).optional() })
  .default({});

const BulkReplayBody = z.object({ eventIds: z.array(z.string().min(1).max(64)).min(1).max(100) });

const routes: FastifyPluginAsync = async (app) => {
  const { db, queue } = app.ctx;

  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const q = ListQuery.parse(req.query);
    const filters: SQL[] = [];
    if (q.sourceId) filters.push(eq(events.sourceId, q.sourceId));
    if (q.status) filters.push(eq(events.status, q.status));
    if (q.since) filters.push(gte(events.receivedAt, q.since));
    if (q.until) filters.push(lt(events.receivedAt, q.until));
    if (q.q) {
      const term = `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      filters.push(or(eq(events.id, q.q), ilike(events.body, term))!);
    }
    const where = filters.length ? and(...filters) : undefined;

    const [rows, totals] = await Promise.all([
      db
        .select({
          id: events.id,
          sourceId: events.sourceId,
          sourceName: sources.name,
          sourceSlug: sources.slug,
          method: events.method,
          contentType: events.contentType,
          signatureVerified: events.signatureVerified,
          status: events.status,
          receivedAt: events.receivedAt,
        })
        .from(events)
        .innerJoin(sources, eq(events.sourceId, sources.id))
        .where(where)
        .orderBy(desc(events.receivedAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db.select({ total: count() }).from(events).where(where),
    ]);
    const total = totals[0]?.total ?? 0;
    return { data: rows, page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) };
  });

  app.get('/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const event = await db.query.events.findFirst({
      where: eq(events.id, id),
      with: { source: { columns: { id: true, name: true, slug: true } } },
    });
    if (!event) throw notFound('Event');
    const dels = await db
      .select({ delivery: deliveries, destinationName: destinations.name, destinationUrl: destinations.url })
      .from(deliveries)
      .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
      .where(eq(deliveries.eventId, id))
      .orderBy(desc(deliveries.createdAt));
    const ids = dels.map((d) => d.delivery.id);
    const atts = ids.length
      ? await db.select().from(attempts).where(inArray(attempts.deliveryId, ids)).orderBy(asc(attempts.createdAt))
      : [];
    return {
      event,
      deliveries: dels.map((d) => ({
        ...d.delivery,
        destinationName: d.destinationName,
        destinationUrl: d.destinationUrl,
        attempts: atts.filter((a) => a.deliveryId === d.delivery.id),
      })),
    };
  });

  app.post('/:id/replay', { preHandler: app.requireRole('DEVELOPER') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const body = ReplayBody.parse(req.body ?? {});
    const event = await db.query.events.findFirst({ where: eq(events.id, id) });
    if (!event) throw notFound('Event');
    const created = await replayEvent(db, queue, event.id, event.sourceId, body.destinationIds);
    if (created.length === 0) throw badRequest('No matching destinations to replay to');
    reply.status(202);
    return { replayed: created.length, deliveryIds: created };
  });

  app.post('/replay', { preHandler: app.requireRole('DEVELOPER') }, async (req, reply) => {
    const { eventIds } = BulkReplayBody.parse(req.body);
    const rows = await db
      .select({ id: events.id, sourceId: events.sourceId })
      .from(events)
      .where(inArray(events.id, eventIds));
    let total = 0;
    for (const e of rows) total += (await replayEvent(db, queue, e.id, e.sourceId)).length;
    reply.status(202);
    return { events: rows.length, replayed: total };
  });
};

export default routes;
