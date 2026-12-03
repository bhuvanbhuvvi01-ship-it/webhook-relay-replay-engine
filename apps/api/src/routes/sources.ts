import { count, desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { destinations, events, sources, type Source } from '../db/schema.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { newSecret } from '../lib/ids.js';
import { hasAtLeast } from '../plugins/auth.js';
import { createDeliveriesForEvent } from '../services/deliveries.js';

export const IdParams = z.object({ id: z.string().min(1).max(64) });

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase letters, numbers and single dashes');

const headerName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{1,64}$/, 'Invalid header name');

const CreateSource = z.object({
  name: z.string().trim().min(1).max(100),
  slug,
  description: z.string().trim().max(500).optional(),
  signatureHeader: headerName.default('x-webhook-signature'),
  verifySignature: z.boolean().default(true),
});

const TestEventBody = z
  .object({ payload: z.record(z.string(), z.unknown()).optional() })
  .default({});

const UpdateSource = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).nullable(),
    signatureHeader: headerName,
    verifySignature: z.boolean(),
    isActive: z.boolean(),
  })
  .partial();

/** Viewers can see configuration but never secrets. */
export function maskSecret(secret: string, req: FastifyRequest): string {
  return hasAtLeast(req.user.role, 'DEVELOPER') ? secret : `${secret.slice(0, 8)}${'•'.repeat(12)}`;
}

function present(s: Source, req: FastifyRequest, ingestBase: string) {
  return { ...s, signingSecret: maskSecret(s.signingSecret, req), ingestUrl: `${ingestBase}/in/${s.slug}` };
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, config } = app.ctx;
  const base = config.PUBLIC_INGEST_BASE_URL.replace(/\/$/, '');

  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const rows = await db
      .select({
        source: sources,
        destinationCount: sql<number>`(select count(*)::int from ${destinations} d where d.source_id = ${sources.id})`,
        eventCount: sql<number>`(select count(*)::int from ${events} e where e.source_id = ${sources.id})`,
        lastEventAt: sql<Date | null>`(select max(e.received_at) from ${events} e where e.source_id = ${sources.id})`,
      })
      .from(sources)
      .orderBy(desc(sources.createdAt));
    return {
      data: rows.map((r) => ({
        ...present(r.source, req, base),
        destinationCount: r.destinationCount,
        eventCount: r.eventCount,
        lastEventAt: r.lastEventAt,
      })),
    };
  });

  app.get('/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const s = await db.query.sources.findFirst({
      where: eq(sources.id, id),
      with: { destinations: { orderBy: desc(destinations.createdAt) } },
    });
    if (!s) throw notFound('Source');
    const { destinations: dests, ...source } = s;
    const [{ total }] = (await db.select({ total: count() }).from(events).where(eq(events.sourceId, id))) as [
      { total: number },
    ];
    return {
      source: { ...present(source, req, base), eventCount: total },
      destinations: dests.map((d) => ({ ...d, signingSecret: maskSecret(d.signingSecret, req) })),
    };
  });

  app.post('/', { preHandler: app.requireRole('DEVELOPER') }, async (req, reply) => {
    const body = CreateSource.parse(req.body);
    const clash = await db.query.sources.findFirst({ where: eq(sources.slug, body.slug) });
    if (clash) throw conflict(`Slug "${body.slug}" is already in use`);
    const [created] = await db
      .insert(sources)
      .values({ ...body, signingSecret: newSecret() })
      .returning();
    reply.status(201);
    return { source: present(created!, req, base) };
  });

  app.patch('/:id', { preHandler: app.requireRole('DEVELOPER') }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = UpdateSource.parse(req.body);
    const [updated] = await db
      .update(sources)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(sources.id, id))
      .returning();
    if (!updated) throw notFound('Source');
    return { source: present(updated, req, base) };
  });

  app.post('/:id/rotate-secret', { preHandler: app.requireRole('DEVELOPER') }, async (req) => {
    const { id } = IdParams.parse(req.params);
    const [updated] = await db
      .update(sources)
      .set({ signingSecret: newSecret(), updatedAt: new Date() })
      .where(eq(sources.id, id))
      .returning();
    if (!updated) throw notFound('Source');
    return { source: present(updated, req, base) };
  });

  /** Injects a synthetic event (as if the provider had sent it) to exercise the delivery pipeline. */
  app.post('/:id/test-event', { preHandler: app.requireRole('DEVELOPER') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const { payload } = TestEventBody.parse(req.body ?? {});
    const source = await db.query.sources.findFirst({ where: eq(sources.id, id) });
    if (!source) throw notFound('Source');
    if (!source.isActive) throw badRequest('Source is paused');
    const body = JSON.stringify(
      payload ?? { type: 'relay.test', id: `test_${Date.now()}`, created: new Date().toISOString(), data: { ok: true } },
    );
    const result = await db.transaction(async (tx) => {
      const [event] = await tx
        .insert(events)
        .values({
          sourceId: source.id,
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-relay-test-event': 'true' },
          body,
          contentType: 'application/json',
          signatureVerified: true,
        })
        .returning({ id: events.id });
      return { id: event!.id, deliveryIds: await createDeliveriesForEvent(tx, event!.id, source.id) };
    });
    const now = new Date();
    await app.ctx.queue.scheduleMany(result.deliveryIds.map((d) => ({ id: d, dueAt: now })));
    reply.status(202);
    return { id: result.id, deliveries: result.deliveryIds.length };
  });

  app.delete('/:id', { preHandler: app.requireRole('ADMIN') }, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const deleted = await db.delete(sources).where(eq(sources.id, id)).returning({ id: sources.id });
    if (deleted.length === 0) throw notFound('Source');
    reply.status(204);
  });
};

export default routes;
