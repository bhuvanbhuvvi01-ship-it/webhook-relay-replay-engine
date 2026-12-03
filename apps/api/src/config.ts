import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  PUBLIC_INGEST_BASE_URL: z.string().url().default('http://localhost:4000'),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  INGEST_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(1200),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
  DELIVERY_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(10000),
  ALLOW_PRIVATE_DESTINATIONS: bool.default(false),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = z.infer<typeof EnvSchema>;

let cached: Config | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached && env === process.env) return cached;
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}
