'use client';

import { Plus, Radio } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth';
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, Field, Input, PageHeader, TableSkeleton, td, th } from '@/components/ui';
import { ApiError, api, type Source } from '@/lib/api';
import { formatNumber, timeAgo } from '@/lib/format';
import { useApi } from '@/lib/hooks';

const toSlug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

export default function SourcesPage() {
  const { can } = useAuth();
  const router = useRouter();
  const { data, loading, error, reload } = useApi<{ data: Source[] }>('/sources');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setSaving(true);
    try {
      const res = await api<{ source: Source }>('/sources', {
        method: 'POST',
        json: {
          name,
          slug,
          description: (form.get('description') as string) || undefined,
          verifySignature: form.get('verifySignature') === 'on',
        },
      });
      toast.success(`Source “${res.source.name}” created`);
      router.push(`/sources/${res.source.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not create source');
    } finally {
      setSaving(false);
    }
  };

  const newButton = can('DEVELOPER') ? (
    <Button variant="primary" onClick={() => setOpen(true)}>
      <Plus className="size-4" /> New source
    </Button>
  ) : null;

  return (
    <>
      <PageHeader title="Sources" description="Inbound endpoints that providers like Stripe or GitHub send webhooks to." action={newButton} />

      <Card>
        {loading && !data ? (
          <TableSkeleton />
        ) : error ? (
          <ErrorState message={error.message} onRetry={() => void reload()} />
        ) : data && data.data.length === 0 ? (
          <EmptyState
            icon={<Radio className="size-5" />}
            title="No sources yet"
            description="A source gives you a unique ingest URL and signing secret for one webhook provider."
            action={newButton}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Name</th>
                  <th className={th}>Ingest path</th>
                  <th className={th}>Destinations</th>
                  <th className={th}>Events</th>
                  <th className={th}>Last event</th>
                  <th className={th}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data?.data.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-surface-2/60" onClick={() => router.push(`/sources/${s.id}`)}>
                    <td className={td}>
                      <Link href={`/sources/${s.id}`} className="font-medium hover:text-accent" onClick={(e) => e.stopPropagation()}>
                        {s.name}
                      </Link>
                      {s.description && <p className="mt-0.5 max-w-xs truncate text-xs text-muted">{s.description}</p>}
                    </td>
                    <td className={`${td} font-mono text-xs text-muted`}>/in/{s.slug}</td>
                    <td className={`${td} tabular-nums`}>{s.destinationCount}</td>
                    <td className={`${td} tabular-nums`}>{formatNumber(s.eventCount)}</td>
                    <td className={`${td} text-muted`}>{timeAgo(s.lastEventAt)}</td>
                    <td className={td}>{s.isActive ? <Badge tone="ok">active</Badge> : <Badge>paused</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog open={open} onClose={() => setOpen(false)} title="New source">
        <form id="create-source" onSubmit={create} className="space-y-4">
          <Field label="Name">
            <Input
              required
              maxLength={100}
              value={name}
              placeholder="Stripe Payments"
              onChange={(e) => {
                setName(e.target.value);
                if (!slugTouched) setSlug(toSlug(e.target.value));
              }}
              autoFocus
            />
          </Field>
          <Field label="Slug" hint="Used in the ingest URL: /in/<slug>">
            <Input
              required
              minLength={3}
              maxLength={48}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value.toLowerCase());
              }}
              className="font-mono"
            />
          </Field>
          <Field label="Description">
            <Input name="description" maxLength={500} placeholder="Payment lifecycle events" />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="verifySignature" defaultChecked className="size-4 accent-[var(--accent)]" />
            Require a valid HMAC signature
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={saving}>
              Create source
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
