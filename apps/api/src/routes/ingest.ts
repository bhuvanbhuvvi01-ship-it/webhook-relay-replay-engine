import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { events, sources } from '../db/schema.js';
import { AppError, notFound } from '../lib/errors.js';
import { verifySignature } from '../lib/signature.js';
import { createDeliveriesForEvent } from '../services/deliveries.js';

const Params = z.object({ slug: z.string().min(1).max(48) });

/** Headers never persisted with an event (credentials / transport details). */
const STRIP = new Set(['authorization', 'cookie', 'proxy-authorization', 'host', 'content-length', 'connection']);

function storableHeaders(req: FastifyRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || STRIP.has(k)) continue;
    out[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, queue, config } = app.ctx;

  // Keep the exact bytes the provider sent: signatures are computed over the raw body.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  app.post(
    '/:slug',
    {
      config: {
        rateLimit: {
          max: config.INGEST_RATE_LIMIT_PER_MINUTE,
          timeWindow: '1 minute',
          keyGenerator: (req: FastifyRequest) => `ingest:${(req.params as { slug?: string }).slug ?? 'unknown'}`,
        },
      },
    },
    async (req, reply) => {
      const { slug } = Params.parse(req.params);
      const source = await db.query.sources.findFirst({ where: eq(sources.slug, slug) });
      if (!source || !source.isActive) throw notFound('Source');

      const body = typeof req.body === 'string' ? req.body : '';
      const sigHeader = req.headers[source.signatureHeader];
      const verification = verifySignature(
        source.signingSecret,
        body,
        Array.isArray(sigHeader) ? sigHeader[0] : sigHeader,
      );
      if (source.verifySignature && !verification.valid) {
        throw new AppError(401, 'INVALID_SIGNATURE', `Signature verification failed: ${verification.reason}`);
      }

      const idemHeader = req.headers['idempotency-key'] ?? req.headers['x-idempotency-key'];
      const idempotencyKey = (Array.isArray(idemHeader) ? idemHeader[0] : idemHeader)?.slice(0, 200) ?? null;

      if (idempotencyKey) {
        const dup = await db.query.events.findFirst({
          where: and(eq(events.sourceId, source.id), eq(events.idempotencyKey, idempotencyKey)),
        });
        if (dup) return reply.status(200).send({ id: dup.id, duplicate: true });
      }

      // Persist the event and its deliveries atomically, then hand them to the scheduler.
      const result = await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(events)
          .values({
            sourceId: source.id,
            method: req.method,
            headers: storableHeaders(req),
            body,
            contentType: req.headers['content-type'] ?? null,
            signatureVerified: verification.valid,
            idempotencyKey,
          })
          .onConflictDoNothing()
          .returning({ id: events.id });
        const created = inserted[0];
        if (!created) return null;
        return { id: created.id, deliveryIds: await createDeliveriesForEvent(tx, created.id, source.id) };
      });

      if (!result) {
        // Lost a race with a concurrent request carrying the same idempotency key.
        const dup = await db.query.events.findFirst({
          where: and(eq(events.sourceId, source.id), eq(events.idempotencyKey, idempotencyKey ?? '')),
        });
        return reply.status(200).send({ id: dup?.id, duplicate: true });
      }

      const now = new Date();
      await queue.scheduleMany(result.deliveryIds.map((id) => ({ id, dueAt: now })));
      return reply.status(202).send({ id: result.id, deliveries: result.deliveryIds.length });
    },
  );
};

export default routes;
