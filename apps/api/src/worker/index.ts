import { Redis } from 'ioredis';
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { DeliveryQueue } from '../lib/queue.js';
import { processDelivery, recoverStaleDeliveries, type ProcessorDeps } from './processor.js';

const POLL_INTERVAL_MS = 500;
const RECOVERY_INTERVAL_MS = 30_000;

function log(level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ level, time: new Date().toISOString(), component: 'worker', msg, ...extra }));
}

async function main() {
  const config = loadConfig();
  const { db, pool } = createDb(config.DATABASE_URL, config.WORKER_CONCURRENCY + 2);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new DeliveryQueue(redis);
  const deps: ProcessorDeps = {
    db,
    queue,
    allowPrivateDestinations: config.ALLOW_PRIVATE_DESTINATIONS,
    defaultTimeoutMs: config.DELIVERY_TIMEOUT_MS,
  };

  let running = true;
  let inFlight = 0;

  const recovery = setInterval(() => {
    recoverStaleDeliveries(db, queue)
      .then((r) => {
        if (r.requeued || r.released) log('info', 'recovery sweep', r);
      })
      .catch((err: Error) => log('error', 'recovery sweep failed', { error: err.message }));
  }, RECOVERY_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    if (!running) return;
    running = false;
    log('info', 'shutting down', { signal, inFlight });
    clearInterval(recovery);
    const deadline = Date.now() + 30_000;
    while (inFlight > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    await redis.quit();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await recoverStaleDeliveries(db, queue);
  log('info', 'worker started', { concurrency: config.WORKER_CONCURRENCY });

  while (running) {
    const capacity = config.WORKER_CONCURRENCY - inFlight;
    const ids = capacity > 0 ? await queue.claimDue(capacity).catch(() => [] as string[]) : [];
    for (const id of ids) {
      inFlight++;
      processDelivery(deps, id)
        .then((outcome) => log('info', 'delivery processed', { deliveryId: id, outcome }))
        .catch((err: Error) => log('error', 'delivery processing failed', { deliveryId: id, error: err.message }))
        .finally(() => {
          inFlight--;
        });
    }
    if (ids.length === 0) await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

main().catch((err: unknown) => {
  log('error', 'worker crashed', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
