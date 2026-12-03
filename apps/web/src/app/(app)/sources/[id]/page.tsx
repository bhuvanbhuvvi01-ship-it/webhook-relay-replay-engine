'use client';

import { ArrowLeft, Eye, EyeOff, Plus, RefreshCw, Send, Trash2, Waypoints } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Code,
  CopyButton,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Skeleton,
  td,
  th,
} from '@/components/ui';
import { ApiError, api, type Destination, type Source } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { useApi } from '@/lib/hooks';

interface Detail {
  source: Source & { eventCount: number };
  destinations: Destination[];
}

function Secret({ value, canReveal }: { value: string; canReveal: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-center gap-1 rounded-lg border border-border bg-surface-2 py-1 pl-3 pr-1">
      <code className="flex-1 truncate font-mono text-xs">{shown || !canReveal ? value : `${value.slice(0, 8)}${'•'.repeat(24)}`}</code>
      {canReveal && (
        <>
          <Button size="sm" variant="ghost" onClick={() => setShown((s) => !s)} aria-label={shown ? 'Hide secret' : 'Reveal secret'}>
            {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </Button>
          <CopyButton value={value} label="Copy secret" />
        </>
      )}
    </div>
  );
}

export default function SourceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useAuth();
  const { data, loading, error, reload } = useApi<Detail>(`/sources/${id}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [destOpen, setDestOpen] = useState(false);

  const run = async (key: string, fn: () => Promise<unknown>, success: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(success);
      await reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Request failed');
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (error || !data) return <Card><ErrorState message={error?.message ?? 'Source not found'} onRetry={() => void reload()} /></Card>;

  const { source, destinations } = data;
  const isDev = can('DEVELOPER');
  const curl = `BODY='{"type":"invoice.paid","amount":4200}'
TS=$(date +%s)
SIG=$(printf '%s' "$TS.$BODY" | openssl dgst -sha256 -hmac '${isDev ? source.signingSecret : '<signing-secret>'}' | sed 's/^.* //')
curl -X POST '${source.ingestUrl}' \\
  -H 'content-type: application/json' \\
  -H "${source.signatureHeader}: t=$TS,v1=$SIG" \\
  -d "$BODY"`;

  const addDestination = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await run(
      'add-dest',
      () =>
        api(`/sources/${source.id}/destinations`, {
          method: 'POST',
          json: {
            name: f.get('name'),
            url: f.get('url'),
            maxAttempts: Number(f.get('maxAttempts')),
            timeoutMs: Number(f.get('timeoutMs')),
          },
        }),
      'Destination added',
    );
    setDestOpen(false);
  };

  return (
    <>
      <Link href="/sources" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> Sources
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{source.name}</h1>
            {source.isActive ? <Badge tone="ok">active</Badge> : <Badge>paused</Badge>}
          </div>
          {source.description && <p className="mt-1 text-sm text-muted">{source.description}</p>}
        </div>
        {isDev && (
          <div className="flex flex-wrap gap-2">
            <Button
              loading={busy === 'test'}
              disabled={!source.isActive || destinations.length === 0}
              title={destinations.length === 0 ? 'Add a destination first' : undefined}
              onClick={() => void run('test', () => api(`/sources/${source.id}/test-event`, { method: 'POST', json: {} }), 'Test event sent')}
            >
              <Send className="size-4" /> Send test event
            </Button>
            <Button
              loading={busy === 'toggle'}
              onClick={() =>
                void run(
                  'toggle',
                  () => api(`/sources/${source.id}`, { method: 'PATCH', json: { isActive: !source.isActive } }),
                  source.isActive ? 'Source paused' : 'Source resumed',
                )
              }
            >
              {source.isActive ? 'Pause' : 'Resume'}
            </Button>
            {can('ADMIN') && (
              <Button
                variant="danger"
                loading={busy === 'delete'}
                onClick={async () => {
                  if (!window.confirm(`Delete “${source.name}” and all of its events? This cannot be undone.`)) return;
                  setBusy('delete');
                  try {
                    await api(`/sources/${source.id}`, { method: 'DELETE' });
                    toast.success('Source deleted');
                    router.push('/sources');
                  } catch (err) {
                    toast.error(err instanceof ApiError ? err.message : 'Delete failed');
                    setBusy(null);
                  }
                }}
              >
                <Trash2 className="size-4" /> Delete
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Ingest endpoint" description={`${formatNumber(source.eventCount)} events received`} />
          <div className="space-y-4 p-5">
            <Field label="URL">
              <div className="flex items-center gap-1 rounded-lg border border-border bg-surface-2 py-1 pl-3 pr-1">
                <code className="flex-1 truncate font-mono text-xs">{source.ingestUrl}</code>
                <CopyButton value={source.ingestUrl} label="Copy URL" />
              </div>
            </Field>
            <Field label="Signing secret" hint={`Sent by the provider in the “${source.signatureHeader}” header as t=<unix>,v1=<hmac-sha256>.`}>
              <Secret value={source.signingSecret} canReveal={isDev} />
            </Field>
            <div className="flex items-center justify-between">
              <span className="text-sm">
                Signature verification{' '}
                {source.verifySignature ? <Badge tone="ok">required</Badge> : <Badge tone="warn">off</Badge>}
              </span>
              {isDev && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    loading={busy === 'verify'}
                    onClick={() =>
                      void run(
                        'verify',
                        () => api(`/sources/${source.id}`, { method: 'PATCH', json: { verifySignature: !source.verifySignature } }),
                        'Verification updated',
                      )
                    }
                  >
                    {source.verifySignature ? 'Disable' : 'Enable'}
                  </Button>
                  <Button
                    size="sm"
                    loading={busy === 'rotate'}
                    onClick={() => {
                      if (!window.confirm('Rotate the signing secret? The provider must be updated with the new secret.')) return;
                      void run('rotate', () => api(`/sources/${source.id}/rotate-secret`, { method: 'POST', json: {} }), 'Secret rotated');
                    }}
                  >
                    <RefreshCw className="size-3.5" /> Rotate
                  </Button>
                </div>
              )}
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader title="Send a signed request" description="Try it from your terminal" action={<CopyButton value={curl} label="Copy command" />} />
          <div className="p-5">
            <Code className="max-h-64">{curl}</Code>
          </div>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader
          title="Destinations"
          description="Every event is delivered to each active destination, signed with the destination’s own secret."
          action={
            isDev && (
              <Button size="sm" variant="primary" onClick={() => setDestOpen(true)}>
                <Plus className="size-3.5" /> Add destination
              </Button>
            )
          }
        />
        {destinations.length === 0 ? (
          <EmptyState
            icon={<Waypoints className="size-5" />}
            title="No destinations"
            description="Events are stored but not forwarded anywhere until you add a destination."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Name</th>
                  <th className={th}>URL</th>
                  <th className={th}>Retry policy</th>
                  <th className={th}>Status</th>
                  {isDev && <th className={`${th} text-right`}>Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {destinations.map((d) => (
                  <tr key={d.id}>
                    <td className={`${td} font-medium`}>{d.name}</td>
                    <td className={`${td} max-w-xs truncate font-mono text-xs text-muted`} title={d.url}>
                      {d.url}
                    </td>
                    <td className={`${td} text-xs text-muted`}>
                      {d.maxAttempts} attempts · {d.timeoutMs / 1000}s timeout
                    </td>
                    <td className={td}>{d.isActive ? <Badge tone="ok">active</Badge> : <Badge>disabled</Badge>}</td>
                    {isDev && (
                      <td className={`${td} text-right`}>
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busy === `toggle-${d.id}`}
                            onClick={() =>
                              void run(
                                `toggle-${d.id}`,
                                () => api(`/destinations/${d.id}`, { method: 'PATCH', json: { isActive: !d.isActive } }),
                                d.isActive ? 'Destination disabled' : 'Destination enabled',
                              )
                            }
                          >
                            {d.isActive ? 'Disable' : 'Enable'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Delete ${d.name}`}
                            loading={busy === `del-${d.id}`}
                            onClick={() => {
                              if (!window.confirm(`Delete destination “${d.name}”? Its delivery history is removed too.`)) return;
                              void run(`del-${d.id}`, () => api(`/destinations/${d.id}`, { method: 'DELETE' }), 'Destination deleted');
                            }}
                          >
                            <Trash2 className="size-3.5 text-err" />
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog open={destOpen} onClose={() => setDestOpen(false)} title="Add destination">
        <form onSubmit={(e) => void addDestination(e)} className="space-y-4">
          <Field label="Name">
            <Input name="name" required maxLength={100} placeholder="Billing service" autoFocus />
          </Field>
          <Field label="URL" hint="Must be http(s). Private network addresses are blocked in production.">
            <Input name="url" type="url" required placeholder="https://api.example.com/webhooks" className="font-mono" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Max attempts">
              <Input name="maxAttempts" type="number" min={1} max={20} defaultValue={6} required />
            </Field>
            <Field label="Timeout (ms)">
              <Input name="timeoutMs" type="number" min={500} max={30000} step={500} defaultValue={10000} required />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setDestOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy === 'add-dest'}>
              Add destination
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
