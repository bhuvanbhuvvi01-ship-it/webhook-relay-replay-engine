'use client';

import { ShieldOff, Users } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/auth';
import { Card, EmptyState, ErrorState, PageHeader, Select, TableSkeleton, td, th } from '@/components/ui';
import { ApiError, api, type Role, type User } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useApi } from '@/lib/hooks';

const ROLE_HELP: Record<Role, string> = {
  ADMIN: 'Everything, including team management and deleting sources',
  DEVELOPER: 'Manage sources & destinations, replay and retry deliveries',
  VIEWER: 'Read-only access; secrets are masked',
};

export default function UsersPage() {
  const { user: me, can, loading: authLoading } = useAuth();
  const isAdmin = can('ADMIN');
  const { data, loading, error, reload } = useApi<{ data: User[] }>(isAdmin ? '/users' : null);
  const [saving, setSaving] = useState<string | null>(null);

  const changeRole = async (u: User, role: Role) => {
    setSaving(u.id);
    try {
      await api(`/users/${u.id}/role`, { method: 'PATCH', json: { role } });
      toast.success(`${u.name} is now ${role.toLowerCase()}`);
      await reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update role');
    } finally {
      setSaving(null);
    }
  };

  if (!authLoading && !isAdmin) {
    return (
      <Card>
        <EmptyState icon={<ShieldOff className="size-5" />} title="Admins only" description="Ask an admin if you need a different role." />
      </Card>
    );
  }

  return (
    <>
      <PageHeader title="Team" description="New sign-ups join as viewers. Promote teammates who need to configure or replay." />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {(Object.keys(ROLE_HELP) as Role[]).map((r) => (
          <Card key={r} className="p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{r.toLowerCase()}</p>
            <p className="mt-1 text-sm">{ROLE_HELP[r]}</p>
          </Card>
        ))}
      </div>
      <Card>
        {(loading || authLoading) && !data ? (
          <TableSkeleton rows={4} cols={4} />
        ) : error ? (
          <ErrorState message={error.message} onRetry={() => void reload()} />
        ) : !data || data.data.length === 0 ? (
          <EmptyState icon={<Users className="size-5" />} title="No teammates yet" description="Share the sign-up link with your team." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Name</th>
                  <th className={th}>Email</th>
                  <th className={th}>Joined</th>
                  <th className={th}>Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.data.map((u) => (
                  <tr key={u.id}>
                    <td className={`${td} font-medium`}>
                      {u.name} {u.id === me?.id && <span className="text-xs text-muted">(you)</span>}
                    </td>
                    <td className={`${td} text-muted`}>{u.email}</td>
                    <td className={`${td} text-muted`}>{formatDateTime(u.createdAt)}</td>
                    <td className={td}>
                      <Select
                        value={u.role}
                        disabled={saving === u.id}
                        onChange={(e) => void changeRole(u, e.target.value as Role)}
                        aria-label={`Role for ${u.name}`}
                      >
                        <option value="ADMIN">Admin</option>
                        <option value="DEVELOPER">Developer</option>
                        <option value="VIEWER">Viewer</option>
                      </Select>
                    </td>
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
