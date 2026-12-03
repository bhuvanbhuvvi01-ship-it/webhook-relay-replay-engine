import type { Redis } from 'ioredis';

/**
 * Delivery scheduling queue backed by a Redis sorted set (score = due time in ms).
 * PostgreSQL remains the source of truth; the worker's recovery sweep re-enqueues
 * any due PENDING delivery, so losing Redis data never loses a webhook.
 */
export const SCHEDULE_KEY = 'relay:deliveries:scheduled';

const CLAIM_DUE_SCRIPT = `
local items = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
if #items > 0 then
  redis.call('ZREM', KEYS[1], unpack(items))
end
return items
`;

export class DeliveryQueue {
  constructor(
    private readonly redis: Redis,
    private readonly key = SCHEDULE_KEY,
  ) {}

  async schedule(deliveryId: string, dueAt: Date = new Date()): Promise<void> {
    await this.redis.zadd(this.key, dueAt.getTime(), deliveryId);
  }

  async scheduleMany(items: { id: string; dueAt: Date }[]): Promise<void> {
    if (items.length === 0) return;
    const args: (string | number)[] = [];
    for (const i of items) args.push(i.dueAt.getTime(), i.id);
    await this.redis.zadd(this.key, ...args);
  }

  /** Atomically pops up to `limit` deliveries whose due time has passed. */
  async claimDue(limit: number, now = Date.now()): Promise<string[]> {
    const res = (await this.redis.eval(CLAIM_DUE_SCRIPT, 1, this.key, now, limit)) as string[] | null;
    return res ?? [];
  }

  async size(): Promise<number> {
    return this.redis.zcard(this.key);
  }

  async clear(): Promise<void> {
    await this.redis.del(this.key);
  }
}
