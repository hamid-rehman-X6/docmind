'use client';
import { Tabs } from 'radix-ui';
import { z } from 'zod';
import { documentSchema, statuses } from '@docmind/shared/ui';
import { active, base, useRead } from '@/lib/data';
import { Loading, Failure, Badge } from '@/components/ui/base';
import { Actions } from './actions';
function Chunks({ path }: { path: string }) {
  const q = useRead(path + '/chunks', z.string().array());
  return q.error ? (
    <Failure error={q.error} retry={q.refetch} />
  ) : q.isPending ? (
    <Loading />
  ) : (
    <div>
      {q.data?.map((s, i) => (
        <blockquote key={i}>{s}</blockquote>
      ))}
    </div>
  );
}
export function Timeline({ status }: { status: string }) {
  return (
    <ol className="timeline">
      {statuses
        .filter((s) => s !== 'failed')
        .map((s) => (
          <li key={s} aria-current={s === status ? 'step' : undefined}>
            {s.replace('_', ' ')}
          </li>
        ))}
    </ol>
  );
}
export function Detail({ id, documentId }: { id: string; documentId: string }) {
  const path = base(id) + '/documents/' + documentId,
    q = useRead(path, documentSchema, (d) => !!d && active(d.status));
  if (q.error) return <Failure error={q.error} retry={q.refetch} />;
  if (!q.data) return <Loading />;
  const d = q.data;
  return (
    <>
      <Badge status={d.status} />
      <h1>{d.filename}</h1>
      <Actions details id={id} doc={d} />
      <section className="card">
        <h2>Indexing progress</h2>
        <Timeline status={d.status} />
        {d.errorMessage && <p role="alert">{d.errorMessage}</p>}
      </section>
      <Tabs.Root defaultValue="metadata">
        <Tabs.List aria-label="Document information">
          <Tabs.Trigger value="metadata">Metadata</Tabs.Trigger>
          <Tabs.Trigger value="chunks">Chunks</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="metadata" className="card">
          <dl>
            {Object.entries({
              'Document ID': d.id,
              Type: d.mimeType,
              Bytes: d.sizeBytes,
              Pages: d.pageCount ?? 'Unavailable',
              Created: new Date(d.createdAt).toLocaleString(),
              Attempts: d.attempts,
            }).map(([k, v]) => (
              <div className="listrow" key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </Tabs.Content>
        <Tabs.Content className="card" value="chunks">
          <h2>Chunk preview</h2>
          <Chunks path={path} />
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}
