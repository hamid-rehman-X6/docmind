'use client';
import { Tabs } from 'radix-ui';
import { useState } from 'react';
import { chunkPage, documentSchema, statuses } from '@docmind/shared/ui';
import { active, base, useRead } from '@/lib/data';
import { Loading, Failure, Badge } from '@/components/ui/base';
import { DocumentActivity } from '@/features/activity/feed';
import { Actions } from './actions';
function Chunks({ path }: { path: string }) {
  const [pages, setPages] = useState(['']);
  const cursor = pages.at(-1) ?? '';
  const q = useRead(path + '/chunks' + (cursor ? '?cursor=' + cursor : ''), chunkPage);
  return q.error ? (
    <Failure error={q.error} retry={q.refetch} />
  ) : q.isPending ? (
    <Loading />
  ) : (
    <div>
      {q.data.chunks.length === 0 && <p>No indexed chunks yet.</p>}
      {q.data.chunks.map((chunk, index) => (
        <article className="listrow" key={index}>
          <div>
            <small>
              {chunk.page ? 'Page ' + chunk.page + ' ? ' : ''}
              {chunk.tokenCount} tokens
            </small>
            {chunk.heading && <strong>{chunk.heading}</strong>}
            <blockquote style={{ whiteSpace: 'pre-wrap' }}>{chunk.content}</blockquote>
          </div>
        </article>
      ))}
      <div className="row">
        {pages.length > 1 && (
          <button onClick={() => setPages(pages.slice(0, -1))}>Previous chunks</button>
        )}
        {q.data.nextCursor && (
          <button onClick={() => setPages([...pages, q.data.nextCursor!])}>Next chunks</button>
        )}
      </div>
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
          <Tabs.Trigger value="activity">Activity</Tabs.Trigger>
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
        <Tabs.Content className="card" value="activity">
          <DocumentActivity id={id} documentId={documentId} />
        </Tabs.Content>
        <Tabs.Content className="card" value="chunks">
          <h2>Chunk preview</h2>
          <Chunks path={path} />
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}
