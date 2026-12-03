'use client';

import { ChevronLeft, ChevronRight, Inbox, RotateCcw, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth';
import { Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, StatusBadge, TableSkeleton, td, th } from '@/components/ui';
import { ApiError, api, type EventSummary, type Paged, type Source } from '@/lib/api';
import { formatDateTime, timeAgo } from '@/lib/format';
import { useApi } from '@/lib/hooks';

function EventsView() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { can } = useAuth();
  const page = Number(params.get('page') ?? 1);
  const status = params.get('status') ?? '';
  const sourceId = params.get('sourceId') ?? '';
  const q = params.get('q') ?? '';
  const [search, setSearch] = useState(q);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replaying, setReplaying] = useState(false);

  const query = useMemo(() => {
    const sp = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (status) sp.set('status', status);
    if (sourceId) sp.set('sourceId', sourceId);
    if (q) sp.set('q', q);
    return `/events?${sp}`;
  }, [page, status, sourceId, q]);

  const events = useApi<Paged<EventSummary>>(query, { pollMs: 5000 });
  const sources = useApi<{ data: Source[] }>('/sources');

  const setParam = (updates: Record<string, string>) => {
    const sp = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    if (!('page' in updates)) sp.delete('page');
    setSelected(new Set());
    router.replace(`${pathname}?${sp}`);
  };

  // Debounce free-text search into the URL.
  useEffect(() => {
    if (search === q) return;
    const t = setTimeout(() => setParam({ q: search }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const rows = events.data?.data ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const bulkReplay = async () => {
    setReplaying(true);
    try {
      const res = await api<{ events: number; replayed: number }>('/events/replay', {
        method: 'POST',
        json: { eventIds: [...selected] },
      });
      toast.success(`Replayed ${res.events} events (${res.replayed} deliveries queued)`);
      setSelected(new Set());
      await events.reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Replay failed');
    } finally {
      setReplaying(false);
    }
  };

  const filtered = Boolean(status || sourceId || q);

  return (
    <>
      <PageHeader title="Events" description="Every webhook received, with its delivery outcome. Updates live." />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search payload or event id…"
            className="pl-9"
            aria-label="Search events"
          />
        </div>
        <Select value={sourceId} onChange={(e) => setParam({ sourceId: e.target.value })} aria-label="Filter by source">
          <option value="">All sources</option>
          {sources.data?.data.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(e) => setParam({ status: e.target.value })} aria-label="Filter by status">
          <option value="">All statuses</option>
          <option value="RECEIVED">In progress</option>
          <option value="DELIVERED">Delivered</option>
          <option value="PARTIAL">Partial</option>
          <option value="FAILED">Failed</option>
        </Select>
        {can('DEVELOPER') && selected.size > 0 && (
          <Button variant="primary" loading={replaying} onClick={() => void bulkReplay()}>
            <RotateCcw className="size-4" /> Replay {selected.size}
          </Button>
        )}
      </div>

      <Card>
        {events.loading && !events.data ? (
          <TableSkeleton rows={10} />
        ) : events.error ? (
          <ErrorState message={events.error.message} onRetry={() => void events.reload()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Inbox className="size-5" />}
            title={filtered ? 'No matching events' : 'No events yet'}
            description={filtered ? 'Try clearing a filter or searching for something else.' : 'Events appear here as soon as a provider sends a webhook to one of your sources.'}
            action={
              filtered ? (
                <Button size="sm" onClick={() => { setSearch(''); router.replace(pathname); }}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  {can('DEVELOPER') && (
                    <th className="w-10 pl-5">
                      <input
                        type="checkbox"
                        aria-label="Select all"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))}
                        className="size-4 accent-[var(--accent)]"
                      />
                    </th>
                  )}
                  <th className={th}>Event</th>
                  <th className={th}>Source</th>
                  <th className={th}>Signature</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((e) => (
                  <tr key={e.id} className="hover:bg-surface-2/60">
                    {can('DEVELOPER') && (
                      <td className="pl-5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${e.id}`}
                          checked={selected.has(e.id)}
                          onChange={() => toggle(e.id)}
                          className="size-4 accent-[var(--accent)]"
                        />
                      </td>
                    )}
                    <td className={td}>
                      <Link href={`/events/${e.id}`} className="font-mono text-xs text-accent hover:underline">
                        {e.id}
                      </Link>
                    </td>
                    <td className={td}>{e.sourceName}</td>
                    <td className={td}>
                      {e.signatureVerified ? (
                        <span className="inline-flex items-center gap-1 text-xs text-ok">
                          <ShieldCheck className="size-3.5" /> verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-warn">
                          <ShieldAlert className="size-3.5" /> unsigned
                        </span>
                      )}
                    </td>
                    <td className={td}>
                      <StatusBadge status={e.status} />
                    </td>
                    <td className={`${td} text-right text-muted`} title={formatDateTime(e.receivedAt)}>
                      {timeAgo(e.receivedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {events.data && events.data.total > 0 && (
          <div className="flex items-center justify-between border-t border-border px-5 py-3 text-sm text-muted">
            <span>
              Page {events.data.page} of {events.data.totalPages} · {events.data.total} events
            </span>
            <div className="flex gap-1">
              <Button size="sm" disabled={page <= 1} onClick={() => setParam({ page: String(page - 1) })} aria-label="Previous page">
                <ChevronLeft className="size-4" />
              </Button>
              <Button
                size="sm"
                disabled={page >= events.data.totalPages}
                onClick={() => setParam({ page: String(page + 1) })}
                aria-label="Next page"
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

export default function EventsPage() {
  return (
    <Suspense fallback={<Card><TableSkeleton rows={10} /></Card>}>
      <EventsView />
    </Suspense>
  );
}
