'use client';

import { ArrowRight, CheckCircle2, Clock, Gauge, Inbox, Radio, Skull, Timer } from 'lucide-react';
import Link from 'next/link';
import { Card, CardHeader, EmptyState, ErrorState, PageHeader, Skeleton, StatusBadge, td, th } from '@/components/ui';
import { ThroughputChart } from '@/components/throughput-chart';
import type { EventSummary, Paged, Stats } from '@/lib/api';
import { formatNumber, timeAgo } from '@/lib/format';
import { useApi } from '@/lib/hooks';

export default function OverviewPage() {
  const stats = useApi<Stats>('/stats', { pollMs: 10_000 });
  const recent = useApi<Paged<EventSummary>>('/events?pageSize=8', { pollMs: 10_000 });
  const t = stats.data?.totals;

  const tiles = [
    { label: 'Events (24h)', value: formatNumber(t?.events24h), icon: Inbox },
    { label: 'Delivered (24h)', value: formatNumber(t?.delivered24h), icon: CheckCircle2, tone: 'text-ok' },
    { label: 'Attempt success', value: t?.successRate != null ? `${t.successRate}%` : '—', icon: Gauge },
    { label: 'Avg latency', value: t?.avgLatencyMs != null ? `${t.avgLatencyMs} ms` : '—', icon: Timer },
    { label: 'In retry / queued', value: formatNumber(t?.pending), icon: Clock, tone: 'text-accent' },
    { label: 'Dead letters', value: formatNumber(t?.dead), icon: Skull, tone: t?.dead ? 'text-err' : undefined, href: '/dlq' },
  ];

  return (
    <>
      <PageHeader title="Overview" description="Delivery health across all sources over the last 24 hours." />

      {stats.error ? (
        <Card>
          <ErrorState message={stats.error.message} onRetry={() => void stats.reload()} />
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {tiles.map(({ label, value, icon: Icon, tone, href }) => {
            const body = (
              <Card className="h-full p-4 transition-colors hover:border-accent/40">
                <div className="flex items-center justify-between text-muted">
                  <span className="text-xs">{label}</span>
                  <Icon className={`size-4 ${tone ?? ''}`} />
                </div>
                {stats.loading && !t ? (
                  <Skeleton className="mt-3 h-7 w-16" />
                ) : (
                  <p className={`mt-2 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</p>
                )}
              </Card>
            );
            return href ? (
              <Link key={label} href={href}>
                {body}
              </Link>
            ) : (
              <div key={label}>{body}</div>
            );
          })}
        </div>
      )}

      <Card className="mt-6">
        <CardHeader title="Throughput" description="Events received and deliveries completed per hour (UTC)." />
        <div className="p-5">
          {stats.data ? <ThroughputChart series={stats.data.series} /> : <Skeleton className="h-56 w-full" />}
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader
          title="Latest events"
          action={
            <Link href="/events" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
              View all <ArrowRight className="size-3" />
            </Link>
          }
        />
        {recent.loading && !recent.data ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        ) : recent.data && recent.data.data.length === 0 ? (
          <EmptyState
            icon={<Radio className="size-5" />}
            title="No events yet"
            description="Create a source and point a provider at its ingest URL, or send a test event."
            action={
              <Link href="/sources" className="text-sm font-medium text-accent hover:underline">
                Go to sources →
              </Link>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Event</th>
                  <th className={th}>Source</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {recent.data?.data.map((e) => (
                  <tr key={e.id} className="hover:bg-surface-2/60">
                    <td className={td}>
                      <Link href={`/events/${e.id}`} className="font-mono text-xs text-accent hover:underline">
                        {e.id}
                      </Link>
                    </td>
                    <td className={td}>{e.sourceName}</td>
                    <td className={td}>
                      <StatusBadge status={e.status} />
                    </td>
                    <td className={`${td} text-right text-muted`}>{timeAgo(e.receivedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
