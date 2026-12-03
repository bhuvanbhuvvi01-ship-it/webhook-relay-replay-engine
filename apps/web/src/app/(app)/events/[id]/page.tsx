'use client';

import clsx from 'clsx';
import { ArrowLeft, CheckCircle2, Clock, RotateCcw, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth';
import { Badge, Button, Card, CardHeader, Code, CopyButton, ErrorState, Skeleton, StatusBadge } from '@/components/ui';
import { ApiError, api, type DeliveryDetail, type EventDetail } from '@/lib/api';
import { formatDateTime, prettyBody, timeAgo } from '@/lib/format';
import { useApi } from '@/lib/hooks';

function AttemptTimeline({ delivery }: { delivery: DeliveryDetail }) {
  if (delivery.attempts.length === 0) {
    return <p className="text-xs text-muted">Queued — waiting for the first attempt.</p>;
  }
  return (
    <ol className="relative space-y-3 border-l border-border pl-5">
      {delivery.attempts.map((a) => {
        const ok = a.responseStatus !== null && a.responseStatus >= 200 && a.responseStatus < 300;
        return (
          <li key={a.id} className="relative">
            <span className={clsx('absolute -left-[27px] top-0.5 rounded-full bg-surface', ok ? 'text-ok' : 'text-err')}>
              {ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="font-medium">Attempt {a.attemptNumber}</span>
              <Badge tone={ok ? 'ok' : 'err'}>{a.responseStatus ?? 'no response'}</Badge>
              <span className="text-muted">{a.durationMs} ms</span>
              <span className="text-muted" title={formatDateTime(a.createdAt)}>
                {timeAgo(a.createdAt)}
              </span>
            </div>
            {a.error && <p className="mt-1 text-xs text-err">{a.error}</p>}
            {a.responseBody && <Code className="mt-1.5 max-h-24 p-2">{a.responseBody}</Code>}
          </li>
        );
      })}
      {delivery.status === 'PENDING' && delivery.nextAttemptAt && (
        <li className="relative text-xs text-muted">
          <span className="absolute -left-[27px] top-0.5 rounded-full bg-surface text-accent">
            <Clock className="size-3.5" />
          </span>
          Next attempt {timeAgo(delivery.nextAttemptAt)} (exponential backoff)
        </li>
      )}
    </ol>
  );
}

export default function EventDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const { data, loading, error, reload } = useApi<EventDetail>(`/events/${id}`, { pollMs: 3000 });
  const [tab, setTab] = useState<'body' | 'headers'>('body');
  const [busy, setBusy] = useState<string | null>(null);

  const replay = async (key: string, destinationIds?: string[]) => {
    setBusy(key);
    try {
      const res = await api<{ replayed: number }>(`/events/${id}/replay`, {
        method: 'POST',
        json: destinationIds ? { destinationIds } : {},
      });
      toast.success(`Replay queued to ${res.replayed} destination${res.replayed === 1 ? '' : 's'}`);
      await reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Replay failed');
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (error || !data) return <Card><ErrorState message={error?.message ?? 'Event not found'} onRetry={() => void reload()} /></Card>;

  const { event, deliveries } = data;
  const body = prettyBody(event.body);
  // Group by destination: newest delivery first, older (replayed-over) ones collapsed below.
  const byDestination = new Map<string, DeliveryDetail[]>();
  for (const d of deliveries) byDestination.set(d.destinationId, [...(byDestination.get(d.destinationId) ?? []), d]);

  return (
    <>
      <Link href="/events" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> Events
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-mono text-lg font-semibold">{event.id}</h1>
            <CopyButton value={event.id} label="Copy event id" />
            <StatusBadge status={event.status} />
          </div>
          <p className="mt-1 text-sm text-muted">
            <Link href={`/sources/${event.source.id}`} className="hover:text-accent">
              {event.source.name}
            </Link>{' '}
            · received {formatDateTime(event.receivedAt)} ·{' '}
            {event.signatureVerified ? (
              <span className="inline-flex items-center gap-1 text-ok">
                <ShieldCheck className="size-3.5" /> signature verified
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-warn">
                <ShieldAlert className="size-3.5" /> unsigned
              </span>
            )}
          </p>
        </div>
        {can('DEVELOPER') && (
          <Button variant="primary" loading={busy === 'all'} onClick={() => void replay('all')}>
            <RotateCcw className="size-4" /> Replay to all
          </Button>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <div className="flex gap-1" role="tablist">
              {(['body', 'headers'] as const).map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={clsx(
                    'rounded-md px-2.5 py-1 text-xs font-medium capitalize',
                    tab === t ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
            <CopyButton value={tab === 'body' ? event.body : JSON.stringify(event.headers, null, 2)} label="Copy" />
          </div>
          <div className="p-3">
            {tab === 'body' ? (
              <Code className="max-h-[32rem]">{body || '(empty body)'}</Code>
            ) : (
              <dl className="max-h-[32rem] divide-y divide-border overflow-auto text-xs">
                {Object.entries(event.headers).map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 py-1.5">
                    <dt className="truncate font-mono text-muted">{k}</dt>
                    <dd className="break-all font-mono">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </Card>

        <div className="space-y-4 lg:col-span-3">
          {deliveries.length === 0 && (
            <Card>
              <p className="px-5 py-8 text-center text-sm text-muted">This source had no active destinations when the event arrived.</p>
            </Card>
          )}
          {[...byDestination.values()].map((group) => {
            const [latest, ...older] = group;
            if (!latest) return null;
            return (
              <Card key={latest.destinationId}>
                <CardHeader
                  title={
                    <span className="flex items-center gap-2">
                      {latest.destinationName}
                      <StatusBadge status={latest.status} />
                      {latest.isReplay && <Badge tone="accent">replay</Badge>}
                    </span>
                  }
                  description={<span className="font-mono">{latest.destinationUrl}</span>}
                  action={
                    can('DEVELOPER') && (
                      <Button size="sm" loading={busy === latest.destinationId} onClick={() => void replay(latest.destinationId, [latest.destinationId])}>
                        <RotateCcw className="size-3.5" /> Replay
                      </Button>
                    )
                  }
                />
                <div className="p-5">
                  <p className="mb-3 text-xs text-muted">
                    {latest.attemptCount} of {latest.maxAttempts} attempts used
                    {latest.lastError && latest.status !== 'SUCCEEDED' && <> · last error: {latest.lastError}</>}
                  </p>
                  <AttemptTimeline delivery={latest} />
                  {older.length > 0 && (
                    <details className="mt-4 text-xs">
                      <summary className="cursor-pointer text-muted hover:text-fg">
                        {older.length} earlier deliver{older.length === 1 ? 'y' : 'ies'}
                      </summary>
                      <div className="mt-3 space-y-4">
                        {older.map((d) => (
                          <div key={d.id}>
                            <p className="mb-2 flex items-center gap-2">
                              <StatusBadge status={d.status} /> <span className="text-muted">{formatDateTime(d.createdAt)}</span>
                            </p>
                            <AttemptTimeline delivery={d} />
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      </div>
    </>
  );
}
