/**
 * Seeds a realistic workspace: users for every role, three provider sources, destinations
 * pointing at the demo receiver, and ~24h of event history with successes, retries and
 * dead-lettered deliveries.
 *
 *   SEED_PASSWORD=... npm run seed
 */
import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { attempts, deliveries, destinations, events, sources, users } from '../db/schema.js';
import { newId, newSecret } from '../lib/ids.js';

const databaseUrl = process.env.DATABASE_URL;
const password = process.env.SEED_PASSWORD;
const receiver = (process.env.RECEIVER_URL ?? 'http://localhost:4100').replace(/\/$/, '');
if (!databaseUrl || !password) {
  console.error('DATABASE_URL and SEED_PASSWORD are required');
  process.exit(1);
}

// Small deterministic PRNG so every seed run produces the same shape of data.
let state = 42;
const rand = () => {
  state = (state * 1664525 + 1013904223) % 4294967296;
  return state / 4294967296;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;

const PAYLOADS = {
  'stripe-payments': () => {
    const type = pick(['invoice.paid', 'payment_intent.succeeded', 'charge.refunded', 'customer.subscription.updated']);
    return {
      id: `evt_${Math.floor(rand() * 1e12).toString(36)}`,
      type,
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: `pi_${Math.floor(rand() * 1e12).toString(36)}`,
          amount: Math.floor(rand() * 50000) + 500,
          currency: pick(['usd', 'eur', 'inr', 'gbp']),
          customer: `cus_${Math.floor(rand() * 1e9).toString(36)}`,
        },
      },
    };
  },
  'github-ci': () => ({
    action: pick(['completed', 'requested', 'in_progress']),
    workflow_run: {
      id: Math.floor(rand() * 1e9),
      name: pick(['CI', 'Deploy', 'Nightly E2E']),
      head_branch: pick(['main', 'feat/billing', 'fix/race-condition']),
      conclusion: pick(['success', 'failure', 'cancelled', null]),
    },
    repository: { full_name: 'acme/payments-service' },
  }),
  'shopify-orders': () => ({
    id: Math.floor(rand() * 1e10),
    topic: pick(['orders/create', 'orders/paid', 'orders/fulfilled']),
    total_price: (rand() * 400 + 10).toFixed(2),
    currency: 'USD',
    line_items: [{ sku: `SKU-${Math.floor(rand() * 9999)}`, quantity: Math.ceil(rand() * 3) }],
  }),
} as const;

async function main() {
  await runMigrations(databaseUrl!);
  const { db, pool } = createDb(databaseUrl!);

  await db.execute(sql`TRUNCATE attempts, deliveries, events, destinations, sources, users RESTART IDENTITY CASCADE`);

  const passwordHash = await bcrypt.hash(password!, 12);
  await db.insert(users).values([
    { email: 'admin@relay.dev', name: 'Ada Admin', role: 'ADMIN', passwordHash },
    { email: 'dev@relay.dev', name: 'Dev Patel', role: 'DEVELOPER', passwordHash },
    { email: 'viewer@relay.dev', name: 'Vic Viewer', role: 'VIEWER', passwordHash },
  ]);

  const sourceDefs = [
    { name: 'Stripe Payments', slug: 'stripe-payments', description: 'Payment and subscription lifecycle events from Stripe.' },
    { name: 'GitHub CI', slug: 'github-ci', description: 'Workflow run notifications from GitHub Actions.', signatureHeader: 'x-hub-signature-256' },
    { name: 'Shopify Orders', slug: 'shopify-orders', description: 'Order creation, payment and fulfilment events.' },
  ];
  const createdSources = await db
    .insert(sources)
    .values(sourceDefs.map((s) => ({ ...s, signingSecret: newSecret() })))
    .returning();

  const destDefs: Record<string, { name: string; path: string; behaviour: 'ok' | 'flaky' | 'dead' }[]> = {
    'stripe-payments': [
      { name: 'Billing service', path: '/ok', behaviour: 'ok' },
      { name: 'Analytics warehouse', path: '/flaky?fail_rate=0.3', behaviour: 'flaky' },
    ],
    'github-ci': [
      { name: 'Deploy bot', path: '/ok', behaviour: 'ok' },
      { name: 'Slack notifier', path: '/fail', behaviour: 'dead' },
    ],
    'shopify-orders': [
      { name: 'Fulfilment API', path: '/ok', behaviour: 'ok' },
      { name: 'CRM sync', path: '/flaky?fail_rate=0.5', behaviour: 'flaky' },
    ],
  };

  let eventCount = 0;
  for (const source of createdSources) {
    const dests = await db
      .insert(destinations)
      .values(
        destDefs[source.slug]!.map((d) => ({
          sourceId: source.id,
          name: d.name,
          url: `${receiver}${d.path}`,
          signingSecret: newSecret(),
          maxAttempts: 6,
        })),
      )
      .returning();
    const behaviour = new Map(destDefs[source.slug]!.map((d, i) => [dests[i]!.id, d.behaviour]));

    const n = 40 + Math.floor(rand() * 30);
    for (let i = 0; i < n; i++) {
      const receivedAt = new Date(Date.now() - Math.floor(rand() * 24 * 60 * 60 * 1000));
      const body = JSON.stringify(PAYLOADS[source.slug as keyof typeof PAYLOADS]());
      const eventId = newId('evt');
      const outcomes: string[] = [];
      const deliveryRows: (typeof deliveries.$inferInsert)[] = [];
      const attemptRows: (typeof attempts.$inferInsert)[] = [];

      for (const dest of dests) {
        // The "dead" destination is a realistic incident: it worked until it broke ~6 hours ago.
        const brokeAt = Date.now() - 6 * 60 * 60 * 1000;
        const configured = behaviour.get(dest.id)!;
        const kind = configured === 'dead' && receivedAt.getTime() < brokeAt ? 'ok' : configured;
        const failuresBeforeSuccess = kind === 'ok' ? 0 : kind === 'flaky' ? Math.floor(rand() * 3) : Infinity;
        const totalAttempts = Number.isFinite(failuresBeforeSuccess) ? failuresBeforeSuccess + 1 : dest.maxAttempts;
        const succeeded = Number.isFinite(failuresBeforeSuccess);
        const deliveryId = newId('dlv');
        let t = receivedAt.getTime() + 150;
        for (let a = 1; a <= totalAttempts; a++) {
          const ok = succeeded && a === totalAttempts;
          attemptRows.push({
            deliveryId,
            attemptNumber: a,
            responseStatus: ok ? 200 : kind === 'dead' ? 500 : 503,
            responseBody: ok ? '{"received":true}' : kind === 'dead' ? '{"error":"internal error"}' : '{"error":"temporarily unavailable"}',
            error: ok ? null : `HTTP ${kind === 'dead' ? 500 : 503}`,
            durationMs: 40 + Math.floor(rand() * 400),
            createdAt: new Date(t),
          });
          t += 10_000 * 2 ** (a - 1);
        }
        const completedAt = new Date(Math.min(t, Date.now()));
        deliveryRows.push({
          id: deliveryId,
          eventId,
          destinationId: dest.id,
          status: succeeded ? 'SUCCEEDED' : 'DEAD',
          attemptCount: totalAttempts,
          maxAttempts: dest.maxAttempts,
          nextAttemptAt: null,
          lastError: succeeded ? null : 'HTTP 500',
          createdAt: receivedAt,
          completedAt,
        });
        outcomes.push(succeeded ? 'SUCCEEDED' : 'DEAD');
      }

      const status = outcomes.every((o) => o === 'SUCCEEDED')
        ? 'DELIVERED'
        : outcomes.every((o) => o === 'DEAD')
          ? 'FAILED'
          : 'PARTIAL';
      await db.insert(events).values({
        id: eventId,
        sourceId: source.id,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': `${source.name}/1.0` },
        body,
        contentType: 'application/json',
        signatureVerified: true,
        idempotencyKey: `seed-${eventId}`,
        status,
        receivedAt,
      });
      await db.insert(deliveries).values(deliveryRows);
      await db.insert(attempts).values(attemptRows);
      eventCount++;
    }
  }

  console.log(`Seeded 3 users, ${createdSources.length} sources, ${eventCount} events.`);
  console.log('Log in as admin@relay.dev, dev@relay.dev or viewer@relay.dev with SEED_PASSWORD.');
  await pool.end();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
