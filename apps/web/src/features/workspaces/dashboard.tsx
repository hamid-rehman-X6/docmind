'use client';
import { activityPage } from '@docmind/shared/activity-contract';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usage, conversationPage } from '@docmind/shared/ui';
import { base, useDocs, useRead, useWorkspace } from '@/lib/data';
import { Badge, Loading, Failure, Empty } from '@/components/ui/base';
const Chart = dynamic(() => import('@/features/usage/usage').then((m) => m.Chart));
export function Dashboard({ id }: { id: string }) {
  const w = useWorkspace(id),
    d = useDocs(id),
    u = useRead(base(id) + '/usage?days=30', usage),
    c = useRead(base(id) + '/conversations', conversationPage),
    recent = useRead(base(id) + '/activity?minSeverity=warning&limit=5', activityPage),
    home = '/w/' + id;
  return (
    <>
      <header>
        <div>
          <p>{w.data?.name}</p>
          <h1>Workspace overview</h1>
        </div>
        <Link className="btn primary" href={home + '/documents?upload=1'}>
          Upload documents
        </Link>
      </header>
      <div className="gridstats">
        {[
          [
            'Documents',
            d.data ? String(d.data.documents.length) + (d.data.hasMore ? '+' : '') : '—',
          ],
          ['Indexed chunks', u.data?.chunks],
          ['Monthly tokens', u.data?.quota.used.toLocaleString()],
          [
            'Conversations',
            c.data
              ? String(c.data.conversations.length) + (c.data.nextCursor ? '+' : '')
              : undefined,
          ],
        ].map(([k, v]) => (
          <div className="card" key={k}>
            <small>{k}</small>
            <h2>{v ?? '—'}</h2>
            {k === 'Monthly tokens' && u.data && (
              <progress
                aria-label="Monthly token quota"
                max={u.data.quota.quota}
                value={u.data.quota.used}
              />
            )}
          </div>
        ))}
      </div>
      <section className="card">
        <header>
          <h2>Recent problems</h2>
          <Link href={home + '/activity?minSeverity=warning'}>View activity</Link>
        </header>
        {recent.error ? (
          <Failure error={recent.error} retry={recent.refetch} />
        ) : !recent.data ? (
          <Loading />
        ) : recent.data.items.length ? (
          <ul className="activity-related">
            {recent.data.items.map((event) => (
              <li key={event.id}>
                <Link href={home + '/activity?event=' + event.id}>{event.summary}</Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>No recent problems.</p>
        )}
      </section>
      <div className="card">
        <header>
          <h2>Recent documents</h2>
          <Link href={home + '/documents'}>View library</Link>
        </header>
        {d.error ? (
          <Failure error={d.error} retry={d.refetch} />
        ) : !d.data ? (
          <Loading />
        ) : d.data.documents.length === 0 ? (
          <Empty title="No documents yet">
            <Link href={home + '/documents'}>Upload your first file</Link>
          </Empty>
        ) : (
          d.data.documents.slice(0, 5).map((doc) => (
            <Link className="listrow" key={doc.id} href={home + '/documents/' + doc.id}>
              {doc.filename}
              <Badge status={doc.status} />
            </Link>
          ))
        )}
      </div>
      <div className="card">
        <header>
          <h2>Recent chats</h2>
          <Link href={home + '/chat'}>New chat</Link>
        </header>
        {c.error ? (
          <Failure error={c.error} retry={c.refetch} />
        ) : c.data?.conversations.length ? (
          c.data.conversations.slice(0, 4).map((t) => (
            <Link className="listrow" key={t.id} href={home + '/chat/' + t.id}>
              {t.title}
            </Link>
          ))
        ) : (
          <p>Ask a question to start a conversation.</p>
        )}
      </div>
      <div className="card">
        <h2>Token activity</h2>
        {u.error ? (
          <Failure error={u.error} retry={u.refetch} />
        ) : u.data ? (
          <Chart points={u.data.daily} />
        ) : (
          <Loading />
        )}
      </div>
    </>
  );
}
