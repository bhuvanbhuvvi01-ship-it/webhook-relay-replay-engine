import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { AppError } from './lib/errors.js';
import { DeliveryQueue } from './lib/queue.js';
import authPlugin from './plugins/auth.js';
import authRoutes from './routes/auth.js';
import deliveryRoutes from './routes/deliveries.js';
import destinationRoutes from './routes/destinations.js';
import eventRoutes from './routes/events.js';
import ingestRoutes from './routes/ingest.js';
import sourceRoutes from './routes/sources.js';
import statsRoutes from './routes/stats.js';
import userRoutes from './routes/users.js';

export interface AppContext {
  config: Config;
  db: Database;
  redis: Redis;
  queue: DeliveryQueue;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
}

export async function buildApp(ctx: Omit<AppContext, 'queue'> & { queue?: DeliveryQueue }): Promise<FastifyInstance> {
  const context: AppContext = { ...ctx, queue: ctx.queue ?? new DeliveryQueue(ctx.redis) };
  const { config } = context;

  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-webhook-signature"]'],
          },
    bodyLimit: 1024 * 1024,
    trustProxy: true,
    genReqId: () => crypto.randomUUID(),
  });

  app.decorate('ctx', context);

  await app.register(cors, {
    origin: config.CORS_ORIGINS.split(',').map((o) => o.trim()),
    credentials: true,
  });

  // Global limit for every route; ingest and auth routes override it via route config.
  // (Setting route.config from an onRoute hook does not work: the plugin's own onRoute
  // hook has already run by then, which silently disabled the management limit.)
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/health',
    redis: context.redis,
    nameSpace: 'relay:ratelimit:',
    skipOnError: true,
  });

  await app.register(authPlugin, { secret: config.JWT_SECRET, secureCookies: config.NODE_ENV === 'production' });

  app.setErrorHandler((err: FastifyError | AppError | ZodError, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    return reply.status(status).send({
      error: {
        code: status === 429 ? 'RATE_LIMITED' : (err.code ?? 'INTERNAL_ERROR'),
        message: status >= 500 ? 'Internal server error' : err.message,
      },
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` } });
  });

  app.get('/health', async () => {
    await context.db.execute(sql`select 1`);
    await context.redis.ping();
    return { status: 'ok', time: new Date().toISOString() };
  });

  // Public ingest endpoint (raw body, signature verification, per-source rate limit).
  await app.register(ingestRoutes, { prefix: '/in' });

  // Management API (JWT + RBAC, per-client rate limit).
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(userRoutes, { prefix: '/users' });
      await api.register(sourceRoutes, { prefix: '/sources' });
      await api.register(destinationRoutes);
      await api.register(eventRoutes, { prefix: '/events' });
      await api.register(deliveryRoutes, { prefix: '/deliveries' });
      await api.register(statsRoutes, { prefix: '/stats' });
    },
    { prefix: '/api' },
  );

  return app;
}
