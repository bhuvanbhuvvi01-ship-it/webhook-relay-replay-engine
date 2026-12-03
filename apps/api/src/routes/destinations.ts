import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { destinations, sources } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { newSecret } from '../lib/ids.js';
import { assertSafeDestination } from '../lib/url-guard.js';
import { IdParams, maskSecret } from './sources.js';

const CreateDestination = z.object({
  name: z.string().trim().min(1).max(100),
  url: z.string().trim().url().max(2048),
  maxAttempts: z.number().int().min(1).max(20).default(6),
  timeoutMs: z.number().int().min(500).max(30000).default(10000),
});

const UpdateDestination = z
  .object({
    name: z.string().trim().min(1).max(100),
    url: z.string().trim().url().max(2048),
    maxAttempts: z.number().int().min(1).max(20),
    timeoutMs: z.number().int().min(500).max(30000),
    isActive: z.boolean(),
  })
  .partial();

const routes: FastifyPluginAsync = async (app) => {
  const { db, config } = app.ctx;
  const dev = { preHandler: app.requireRole('DEVELOPER') };

  const checkUrl = async (url: string) => {
    try {
      await assertSafeDestination(url, config.ALLOW_PRIVATE_DESTINATIONS);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
  };

  app.post('/sources/:id/destinations', dev, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const body = CreateDestination.parse(req.body);
    const source = await db.query.sources.findFirst({ where: eq(sources.id, id) });
    if (!source) throw notFound('Source');
    await checkUrl(body.url);
    const [created] = await db
      .insert(destinations)
      .values({ ...body, sourceId: id, signingSecret: newSecret() })
      .returning();
    reply.status(201);
    return { destination: created };
  });

  app.patch('/destinations/:id', dev, async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = UpdateDestination.parse(req.body);
    if (body.url) await checkUrl(body.url);
    const [updated] = await db
      .update(destinations)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(destinations.id, id))
      .returning();
    if (!updated) throw notFound('Destination');
    return { destination: { ...updated, signingSecret: maskSecret(updated.signingSecret, req) } };
  });

  app.delete('/destinations/:id', dev, async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const deleted = await db.delete(destinations).where(eq(destinations.id, id)).returning({ id: destinations.id });
    if (deleted.length === 0) throw notFound('Destination');
    reply.status(204);
  });
};

export default routes;
