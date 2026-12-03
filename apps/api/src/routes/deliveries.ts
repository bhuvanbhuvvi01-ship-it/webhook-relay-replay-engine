import { and, count, desc, eq, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { deliveries, destinations, events, sources } from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { retryDeadDelivery } from '../services/deliveries.js';
import { IdParams } from './sources.js';

const ListQuery = z.object({
  status: z.enum(['PENDING', 'IN_FLIGHT', 'SUCCEEDED', 'DEAD']).optional(),
  destinationId: z.string().max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const routes: FastifyPluginAsync = async (app) => {
  const { db, queue } = app.ctx;

  /** Lists deliveries; `?status=DEAD` is the dead-letter queue. */
  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const q = ListQuery.parse(req.query);
    const filters: SQL[] = [];
    if (q.status) filters.push(eq(deliveries.status, q.status));
    if (q.destinationId) filters.push(eq(deliveries.destinationId, q.destinationId));
    const where = filters.length ? and(...filters) : undefined;
    const [rows, totals] = await Promise.all([
      db
        .select({
          id: deliveries.id,
          eventId: deliveries.eventId,
          status: deliveries.status,
          attemptCount: deliveries.attemptCount,
          maxAttempts: deliveries.maxAttempts,
          lastError: deliveries.lastError,
          nextAttemptAt: deliveries.nextAttemptAt,
          isReplay: deliveries.isReplay,
          createdAt: deliveries.createdAt,
          completedAt: deliveries.completedAt,
          destinationId: destinations.id,
          destinationName: destinations.name,
          destinationUrl: destinations.url,
          sourceName: sources.name,
        })
        .from(deliveries)
        .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
        .innerJoin(events, eq(deliveries.eventId, events.id))
        .innerJoin(sources, eq(events.sourceId, sources.id))
        .where(where)
        .orderBy(desc(deliveries.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db.select({ total: count() }).from(deliveries).where(where),
    ]);
    const total = totals[0]?.total ?? 0;
    return { data: rows, page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) };
  });

  app.post('/:id/retry', { preHandler: app.requireRole('DEVELOPER') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const ok = await retryDeadDelivery(db, queue, id);
    if (!ok) throw notFound('Dead-lettered delivery');
    reply.status(202);
    return { retried: true };
  });
};

export default routes;
