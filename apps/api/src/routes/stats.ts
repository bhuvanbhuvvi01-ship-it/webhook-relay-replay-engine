import { sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';

interface Totals extends Record<string, unknown> {
  events_24h: number;
  delivered_24h: number;
  failed_24h: number;
  pending: number;
  dead: number;
  sources: number;
  destinations: number;
  avg_latency_ms: number | null;
  success_rate: number | null;
}

interface Bucket extends Record<string, unknown> {
  hour: string;
  received: number;
  succeeded: number;
  dead: number;
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, queue } = app.ctx;

  app.get('/', { preHandler: app.authenticate }, async () => {
    const totals = await db.execute<Totals>(sql`
      SELECT
        (SELECT count(*)::int FROM events WHERE received_at > now() - interval '24 hours') AS events_24h,
        (SELECT count(*)::int FROM deliveries WHERE status = 'SUCCEEDED' AND completed_at > now() - interval '24 hours') AS delivered_24h,
        (SELECT count(*)::int FROM deliveries WHERE status = 'DEAD' AND completed_at > now() - interval '24 hours') AS failed_24h,
        (SELECT count(*)::int FROM deliveries WHERE status IN ('PENDING', 'IN_FLIGHT')) AS pending,
        (SELECT count(*)::int FROM deliveries WHERE status = 'DEAD') AS dead,
        (SELECT count(*)::int FROM sources) AS sources,
        (SELECT count(*)::int FROM destinations) AS destinations,
        (SELECT round(avg(duration_ms))::int FROM attempts WHERE created_at > now() - interval '24 hours') AS avg_latency_ms,
        (SELECT round(100.0 * count(*) FILTER (WHERE response_status BETWEEN 200 AND 299) / NULLIF(count(*), 0), 1)::float
           FROM attempts WHERE created_at > now() - interval '24 hours') AS success_rate
    `);
    const series = await db.execute<Bucket>(sql`
      WITH hours AS (
        SELECT generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') AS hour
      )
      SELECT
        to_char(h.hour AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"') AS hour,
        (SELECT count(*)::int FROM events e WHERE e.received_at >= h.hour AND e.received_at < h.hour + interval '1 hour') AS received,
        (SELECT count(*)::int FROM deliveries d WHERE d.status = 'SUCCEEDED' AND d.completed_at >= h.hour AND d.completed_at < h.hour + interval '1 hour') AS succeeded,
        (SELECT count(*)::int FROM deliveries d WHERE d.status = 'DEAD' AND d.completed_at >= h.hour AND d.completed_at < h.hour + interval '1 hour') AS dead
      FROM hours h
      ORDER BY h.hour
    `);
    const t = totals.rows[0]!;
    return {
      totals: {
        events24h: t.events_24h,
        delivered24h: t.delivered_24h,
        failed24h: t.failed_24h,
        pending: t.pending,
        dead: t.dead,
        sources: t.sources,
        destinations: t.destinations,
        avgLatencyMs: t.avg_latency_ms,
        successRate: t.success_rate,
        queueDepth: await queue.size(),
      },
      series: series.rows,
    };
  });
};

export default routes;
