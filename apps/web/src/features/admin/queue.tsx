'use client';
import { useState } from 'react';
import { z } from 'zod';
import { bulkRetryResult, queuePage, queueStats } from '@docmind/shared/ui';
import { base, useAction, useRead, useWorkspace } from '@/lib/data';
import { api } from '@/lib/api';
import { Loading, Failure, Badge, Modal } from '@/components/ui/base';

export function Queue({ id }: { id: string }) {
  const workspace = useWorkspace(id);
  if (workspace.error) return <Failure error={workspace.error} retry={workspace.refetch} />;
  if (!workspace.data) return <Loading />;
  return workspace.data.role === 'member' ? (
    <h1>Administrator access required</h1>
  ) : (
    <Jobs id={id} />
  );
}

function duration(value: number | null) {
  if (value === null) return 'Unavailable';
  return value >= 60_000 ? (value / 60_000).toFixed(1) + ' min' : (value / 1000).toFixed(1) + ' s';
}
function Jobs({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState('');
  const root = base(id);
  const path = root + '/admin/queue';
  const summary = useRead(
    path + '/stats',
    queueStats,
    (data) =>
      !!data &&
      data.counts.queued + data.counts.parsing + data.counts.chunking + data.counts.embedding > 0,
  );
  const failed = useRead(path + '/failed?limit=50&page=' + page, queuePage);
  const recent = useRead(
    path + '/recent?limit=15',
    queuePage,
    (data) =>
      !!data?.items.some((row) =>
        ['queued', 'parsing', 'chunking', 'embedding'].includes(row.status),
      ),
  );
  const action = useAction();
  const stats = summary.data;
  const failedDocs = failed.data?.items ?? [];
  return (
    <>
      <h1>Ingestion queue</h1>
      {summary.error ? (
        <Failure error={summary.error} retry={summary.refetch} />
      ) : !stats ? (
        <Loading />
      ) : (
        <>
          <div className="grid3">
            {Object.entries(stats.counts).map(([status, count]) => (
              <article className="card" key={status}>
                <Badge status={status} />
                <h2>{count}</h2>
              </article>
            ))}
          </div>
          <section className="card">
            <h2>Last 7 days</h2>
            <p>
              Average processing {duration(stats.averageMs)} / p95 {duration(stats.p95Ms)}
            </p>
            <p>
              Failure rate{' '}
              {stats.failureRate === null
                ? 'Unavailable'
                : (100 * stats.failureRate).toFixed(1) + '%'}{' '}
              ({stats.sampleSize} finished)
            </p>
            <p>Oldest queued document {duration(stats.oldestQueuedMs)}</p>
          </section>
        </>
      )}
      <section className="card">
        <header>
          <h2>Failed documents</h2>
          {failedDocs.length > 0 && (
            <button disabled={action.isPending} onClick={() => setConfirm(true)}>
              Retry all on page
            </button>
          )}
        </header>
        {notice && <p role="status">{notice}</p>}
        {failed.error ? (
          <Failure error={failed.error} retry={failed.refetch} />
        ) : failed.isPending ? (
          <Loading />
        ) : failedDocs.length === 0 ? (
          <p>No failed documents on this page.</p>
        ) : (
          failedDocs.map((doc) => (
            <div className="listrow" key={doc.id}>
              <div>
                <strong>{doc.filename}</strong>
                <p>{doc.errorMessage}</p>
                <small>
                  {doc.attempts} attempts
                  {doc.failedAt ? ' / ' + new Date(doc.failedAt).toLocaleString() : ''}
                  {doc.failureCategory ? ' / ' + doc.failureCategory : ''}
                </small>
              </div>
              <button
                disabled={action.isPending}
                onClick={() =>
                  action.mutate(() =>
                    api(root + '/documents/' + doc.id + '/retry', z.unknown(), 'POST'),
                  )
                }
              >
                Retry
              </button>
            </div>
          ))
        )}
        <div className="row">
          {page > 1 && <button onClick={() => setPage(page - 1)}>Previous</button>}
          {failed.data?.hasMore && <button onClick={() => setPage(page + 1)}>Next</button>}
        </div>
      </section>
      <section className="card">
        <h2>Recent documents</h2>
        {recent.error ? (
          <Failure error={recent.error} retry={recent.refetch} />
        ) : recent.isPending ? (
          <Loading />
        ) : !recent.data.items.length ? (
          <p>No recent queue activity.</p>
        ) : (
          recent.data.items.map((doc) => {
            const wait =
              doc.processingStartedAt && doc.queuedAt
                ? Math.max(0, Date.parse(doc.processingStartedAt) - Date.parse(doc.queuedAt))
                : null;
            const end = doc.indexedAt ?? doc.failedAt;
            const elapsed =
              end && doc.processingStartedAt
                ? Math.max(0, Date.parse(end) - Date.parse(doc.processingStartedAt))
                : null;
            return (
              <div className="listrow" key={doc.id}>
                <div>
                  <strong>{doc.filename}</strong>
                  <small>
                    Queue wait {duration(wait)} / Processing {duration(elapsed)}
                  </small>
                </div>
                <Badge status={doc.status} />
              </div>
            );
          })
        )}
      </section>
      <Modal title="Retry failed documents?" open={confirm} close={() => setConfirm(false)}>
        <p>Retry the {failedDocs.length} failed documents on this page.</p>
        <button
          className="primary"
          disabled={!failedDocs.length || action.isPending}
          onClick={() =>
            action.mutate(async () => {
              const result = await api(path + '/retry-all', bulkRetryResult, 'POST', {
                confirm: true,
                documents: failedDocs.map(({ id, attempts }) => ({ id, attempts })),
              });
              setNotice(
                result.retried +
                  ' retried, ' +
                  result.skipped +
                  ' skipped, ' +
                  result.unavailable +
                  ' unavailable.',
              );
              setConfirm(false);
            })
          }
        >
          Confirm retry
        </button>
      </Modal>
    </>
  );
}
