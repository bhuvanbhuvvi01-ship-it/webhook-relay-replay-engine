import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDb, type DbHandle } from '../src/db/client.js';
import { DeliveryQueue } from '../src/lib/queue.js';
import { TEST_DATABASE_URL } from './global-setup.js';

export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';

export interface TestContext {
  app: FastifyInstance;
  config: Config;
  handle: DbHandle;
  redis: Redis;
  queue: DeliveryQueue;
  close: () => Promise<void>;
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    ALLOW_PRIVATE_DESTINATIONS: 'true',
    PUBLIC_INGEST_BASE_URL: 'http://relay.test',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

export async function createTestContext(overrides: Record<string, string> = {}): Promise<TestContext> {
  const config = testConfig(overrides);
  const handle = createDb(config.DATABASE_URL, 5);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
  const queue = new DeliveryQueue(redis);
  const app = await buildApp({ config, db: handle.db, redis, queue });
  await app.ready();
  return {
    app,
    config,
    handle,
    redis,
    queue,
    close: async () => {
      await app.close();
      await redis.quit();
      await handle.pool.end();
    },
  };
}

export async function resetState(ctx: TestContext): Promise<void> {
  await ctx.handle.db.execute(sql`TRUNCATE attempts, deliveries, events, destinations, sources, users CASCADE`);
  await ctx.redis.flushdb();
}

/** Registers a user and returns its bearer token. The first registered user is ADMIN. */
export async function register(
  app: FastifyInstance,
  email: string,
  password = 'Passw0rd!',
): Promise<{ token: string; userId: string; role: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { email, name: email.split('@')[0], password },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const json = res.json() as { token: string; user: { id: string; role: string } };
  return { token: json.token, userId: json.user.id, role: json.user.role };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
