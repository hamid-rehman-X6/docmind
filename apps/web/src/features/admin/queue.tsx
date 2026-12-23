'use client';
import { z } from 'zod';
import { queue } from '@docmind/shared/ui';
import { base, useAction, useRead, useWorkspace } from '@/lib/data';
import { api } from '@/lib/api';
import { Loading, Failure, Badge } from '@/components/ui/base';
export function Queue({ id }: { id: string }) {
  const w = useWorkspace(id);
  if (w.error) return <Failure error={w.error} retry={w.refetch} />;
  if (!w.data) return <Loading />;
  return w.data.role === 'member' ? <h1>Administrator access required</h1> : <Jobs id={id} />;
}
function Jobs({ id }: { id: string }) {
  const path = base(id) + '/admin/queue',
    q = useRead(path, queue),
    a = useAction();
  if (q.error) return <Failure error={q.error} retry={q.refetch} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <h1>Ingestion queue</h1>
      <div className="grid3">
        {(['waiting', 'active', 'failed'] as const).map((k) => (
          <div className="card" key={k}>
            <small>{k}</small>
            <h2>{q.data[k]}</h2>
          </div>
        ))}
      </div>
      <section className="card">
        <h2>Recent jobs</h2>
        {q.data.jobs.length === 0 && <p>No recent jobs.</p>}
        {q.data.jobs.map((j) => (
          <div className="listrow" key={j.id}>
            {j.name}
            <Badge status={j.state} />
            {j.state === 'failed' && (
              <button
                disabled={a.isPending}
                onClick={() =>
                  a.mutate(() => api(path + '/' + j.id + '/retry', z.undefined(), 'POST'))
                }
              >
                Retry
              </button>
            )}
          </div>
        ))}
      </section>
    </>
  );
}
