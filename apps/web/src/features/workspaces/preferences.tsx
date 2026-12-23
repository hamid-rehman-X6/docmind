'use client';
import { Choice } from '@/components/ui/choice';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { z } from 'zod';
import { workspace } from '@docmind/shared/ui';
import { base, useAction, useMe, useWorkspace } from '@/lib/data';
import { api, setToken } from '@/lib/api';
import { Failure, Loading, Modal } from '@/components/ui/base';
export function Account() {
  const m = useMe(),
    t = useTheme();
  const logout = useMutation({
    mutationFn: async () => {
      await api('/auth/logout', z.undefined(), 'POST', undefined, false);
      setToken('');
      location.replace('/login');
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <>
      <h1>Account</h1>
      <section className="card">
        <h2>Profile</h2>
        <p>
          {m.data?.user.name} · {m.data?.user.email}
        </p>
        <label>
          Appearance
          <Choice
            label="Appearance"
            value={t.theme ?? 'system'}
            onValueChange={t.setTheme}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </label>
      </section>
      <section className="card">
        <h2>Security</h2>
        <p>Password changes and session management are coming soon.</p>
        <button disabled={logout.isPending} onClick={() => logout.mutate()}>
          Log out
        </button>
      </section>
    </>
  );
}
export function Settings({ id }: { id: string }) {
  const w = useWorkspace(id),
    a = useAction(),
    [open, set] = useState(false),
    [confirm, change] = useState('');
  if (w.error) return <Failure error={w.error} retry={w.refetch} />;
  if (!w.data) return <Loading />;
  return (
    <>
      <h1>Workspace settings</h1>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          const name = new FormData(e.currentTarget).get('name');
          a.mutate(() => api(base(id), workspace.omit({ role: true }), 'PATCH', { name }));
        }}
      >
        <label>
          Workspace name
          <input
            name="name"
            required
            maxLength={120}
            defaultValue={w.data.name}
            disabled={w.data.role === 'member'}
          />
        </label>
        {w.data.role !== 'member' && <button disabled={a.isPending}>Save changes</button>}
      </form>
      <section className="card">
        <h2>Plan and API</h2>
        <p>
          {w.data.plan} plan · {w.data.monthlyTokenQuota.toLocaleString()} monthly tokens
        </p>
        <p>API keys are coming soon.</p>
      </section>
      {w.data.role === 'owner' && (
        <section className="card">
          <h2>Danger zone</h2>
          <p>Deleting this workspace removes its documents and memberships.</p>
          <button className="danger" onClick={() => set(true)}>
            Delete workspace
          </button>
        </section>
      )}
      <Modal title="Delete workspace" open={open} close={() => set(false)}>
        <label>
          Type {w.data.name} to confirm
          <input value={confirm} onChange={(e) => change(e.target.value)} />
        </label>
        <button
          disabled={a.isPending || confirm !== w.data.name}
          onClick={() =>
            a.mutate(async () => {
              await api(base(id), z.undefined(), 'DELETE', { confirmName: confirm });
              location.assign('/workspaces?choose=1');
            })
          }
        >
          Permanently delete
        </button>
      </Modal>
    </>
  );
}
