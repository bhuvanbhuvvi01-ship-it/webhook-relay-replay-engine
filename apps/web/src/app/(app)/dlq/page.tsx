'use client';

import { CheckCircle2, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, TableSkeleton, td, th } from '@/components/ui';
import { ApiError, api, type DeliveryRow, type Paged } from '@/lib/api';
import { formatDateTime, timeAgo } from '@/lib/format';
import { useApi } from '@/lib/hooks';

export default function DeadLetterPage() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useApi<Paged<DeliveryRow>>(`/deliveries?status=DEAD&pageSize=25&page=${page}`, {
    pollMs: 10_000,
  });
  const [busy, setBusy] = useState<string | null>(null);

  const retry = async (ids: string[], key: string) => {
    setBusy(key);
    let ok = 0;
    for (const id of ids) {
      try {
        await api(`/deliveries/${id}/retry`, { method: 'POST', json: {} });
        ok++;
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Retry failed');
      }
    }
    if (ok) toast.success(`${ok} deliver${ok === 1 ? 'y' : 'ies'} re-queued`);
    setBusy(null);
    await reload();
  };

  const rows = data?.data ?? [];

  return (
    <>
      <PageHeader
        title="Dead letters"
        description="Deliveries that exhausted their retries or were permanently rejected. Fix the destination, then retry."
        action={
          can('DEVELOPER') &&
          rows.length > 0 && (
            <Button variant="primary" loading={busy === 'all'} onClick={() => void retry(rows.map((r) => r.id), 'all')}>
              <RotateCcw className="size-4" /> Retry {rows.length} on this page
            </Button>
          )
        }
      />
      <Card>
        {loading && !data ? (
          <TableSkeleton rows={8} />
        ) : error ? (
          <ErrorState message={error.message} onRetry={() => void reload()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="size-5 text-ok" />}
            title="The dead-letter queue is empty"
            description="Every delivery either succeeded or is still being retried."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Destination</th>
                  <th className={th}>Event</th>
                  <th className={th}>Last error</th>
                  <th className={th}>Attempts</th>
                  <th className={th}>Failed</th>
                  {can('DEVELOPER') && <th className={`${th} text-right`}>Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((d) => (
                  <tr key={d.id} className="hover:bg-surface-2/60">
                    <td className={td}>
                      <p className="font-medium">{d.destinationName}</p>
                      <p className="max-w-56 truncate font-mono text-xs text-muted" title={d.destinationUrl}>
                        {d.sourceName} → {d.destinationUrl}
                      </p>
                    </td>
                    <td className={td}>
                      <Link href={`/events/${d.eventId}`} className="font-mono text-xs text-accent hover:underline">
                        {d.eventId}
                      </Link>
                    </td>
                    <td className={td}>
                      <Badge tone="err">{d.lastError ?? 'unknown'}</Badge>
                    </td>
                    <td className={`${td} tabular-nums`}>
                      {d.attemptCount}/{d.maxAttempts}
                    </td>
                    <td className={`${td} text-muted`} title={formatDateTime(d.completedAt)}>
                      {timeAgo(d.completedAt)}
                    </td>
                    {can('DEVELOPER') && (
                      <td className={`${td} text-right`}>
                        <Button size="sm" loading={busy === d.id} onClick={() => void retry([d.id], d.id)}>
                          <RotateCcw className="size-3.5" /> Retry
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border px-5 py-3 text-sm text-muted">
            <span>
              Page {data.page} of {data.totalPages} · {data.total} dead letters
            </span>
            <div className="flex gap-1">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                <ChevronLeft className="size-4" />
              </Button>
              <Button size="sm" disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}
