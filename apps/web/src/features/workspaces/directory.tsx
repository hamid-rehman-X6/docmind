'use client';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, Library, ArrowUpRight } from 'lucide-react';
import { workspace } from '@docmind/shared/ui';
import { useMe, useAction } from '@/lib/data';
import { api } from '@/lib/api';
import { Modal, Empty } from '@/components/ui/base';
export function Directory() {
  const me = useMe(),
    a = useAction(),
    r = useRouter(),
    [open, set] = useState(false);
  useEffect(() => {
    if (!me.data || location.search.includes('choose')) return;
    const last = localStorage.getItem('docmind:last:' + me.data.user.id);
    if (me.data.workspaces.some((w) => w.id === last)) r.replace('/w/' + last);
  }, [me.data, r]);
  return (
    <>
      <header>
        <h1>Workspaces</h1>
        <button className="primary" onClick={() => set(true)}>
          <Plus />
          New workspace
        </button>
      </header>
      <p>Choose a shared document library.</p>
      <div className="grid3">
        {me.data?.workspaces.map((w) => (
          <Link key={w.id} className="card" href={'/w/' + w.id}>
            <Library />
            <h2>{w.name}</h2>
            <span>
              {w.role} · {w.plan}
            </span>
            <ArrowUpRight />
          </Link>
        ))}
      </div>
      {me.data?.workspaces.length === 0 && <Empty title="Create your first workspace" />}
      <Modal title="Create workspace" open={open} close={() => set(false)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name')).trim();
            a.mutate(async () => {
              const w = await api('/workspaces', workspace, 'POST', { name });
              await me.refetch();
              set(false);
              r.push('/w/' + w.id);
            });
          }}
        >
          <label>
            Workspace name
            <input name="name" required maxLength={120} autoFocus />
          </label>
          <button className="primary" disabled={a.isPending}>
            Create workspace
          </button>
        </form>
      </Modal>
    </>
  );
}
