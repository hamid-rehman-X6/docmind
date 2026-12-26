'use client';
import { Copy, Link2 } from 'lucide-react';
import { toast } from 'sonner';
import { activityDetail, systemStatus } from '@docmind/shared/activity-contract';
import { Failure, Loading, Modal } from '@/components/ui/base';
import { base, useRead } from '@/lib/data';
import { absolute, display, relative } from './timeline';

const factLabels: Record<string, string> = {
  elapsedMs: 'Time elapsed (ms)',
  durationMs: 'Duration (ms)',
  costUsd: 'Estimated cost (USD)',
  retryInMs: 'Retry delay (ms)',
  maxAttempts: 'Maximum attempts',
  errorCode: 'Error code',
  requestId: 'Request reference',
  jobId: 'Job reference',
  correlationId: 'Correlation reference',
  ipAddress: 'IP address',
  userAgent: 'Browser or client',
  bytes: 'Size (bytes)',
};
function Facts({ rows }: { rows: [string, string | number | null | undefined][] }) {
  return (
    <dl className="activity-facts">
      {rows
        .filter(([, value]) => value != null)
        .map(([key, value]) => (
          <div key={key}>
            <dt>{factLabels[key] ?? display(key)}</dt>
            <dd>{typeof value === 'number' ? value.toLocaleString() : value}</dd>
          </div>
        ))}
    </dl>
  );
}
async function copy(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(label + ' copied');
  } catch {
    toast.error('Copy was unavailable.');
  }
}

export function EventDrawer({
  id,
  eventId,
  admin,
  utc,
  close,
  open,
  filter,
}: {
  id: string;
  eventId: string;
  admin: boolean;
  utc: boolean;
  close: () => void;
  open: (id: string) => void;
  filter: (type: string, id: string) => void;
}) {
  const details = useRead(base(id) + '/activity/' + encodeURIComponent(eventId), activityDetail);
  const event = details.data?.event;
  return (
    <Modal placement="right" title="Activity details" open close={close}>
      {details.error ? (
        <Failure error={details.error} retry={details.refetch} />
      ) : !event ? (
        <Loading />
      ) : (
        <div className="activity-panel">
          <div className="activity-meta">
            <span className="activity-tag">{display(event.category)}</span>
            <span>{display(event.severity)}</span>
            <time>{absolute(event.occurredAt, utc)}</time>
          </div>
          <section>
            <h3>What happened</h3>
            <p>{event.summary}</p>
          </section>
          {event.explanation && (
            <section>
              <h3>Why</h3>
              <p>{event.explanation}</p>
            </section>
          )}
          {event.hint && (
            <section>
              <h3>What you can do</h3>
              <p>{event.hint}</p>
            </section>
          )}
          {event.details && Object.keys(event.details).length > 0 && (
            <section>
              <h3>Event details</h3>
              <Facts rows={Object.entries(event.details)} />
            </section>
          )}
          {admin && (
            <details className="activity-technical">
              <summary>Technical details</summary>
              <Facts
                rows={Object.entries({
                  errorCode: event.errorCode,
                  requestId: event.requestId,
                  jobId: event.jobId,
                  correlationId: event.correlationId,
                  durationMs: event.durationMs,
                  ipAddress: event.ipAddress,
                  userAgent: event.userAgent,
                })}
              />
            </details>
          )}
          <div className="activity-controls">
            <button onClick={() => void copy(location.href, 'Link')}>
              <Link2 size={16} />
              Copy link
            </button>
            {event.requestId && (
              <button onClick={() => void copy(event.requestId!, 'Reference')}>
                <Copy size={16} />
                Copy reference
              </button>
            )}
            {event.targetId && event.targetType && (
              <button onClick={() => filter(event.targetType!, event.targetId!)}>
                Show all events for this {event.targetType}
              </button>
            )}
          </div>
          <section>
            <h3>Related events</h3>
            {details.data?.related.length ? (
              <ol className="activity-related">
                {details.data.related.map((row) => (
                  <li key={row.id}>
                    <button onClick={() => open(row.id)}>
                      {row.summary}
                      <small>{absolute(row.occurredAt, utc)}</small>
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p>No related events yet.</p>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

export function StatusPanel({ id, utc }: { id: string; utc: boolean }) {
  const status = useRead(base(id) + '/admin/system-status', systemStatus);
  if (status.error) return <Failure error={status.error} retry={status.refetch} />;
  if (!status.data) return <Loading />;
  return (
    <section className="activity-system">
      <header>
        <h2>Service status</h2>
        <button onClick={() => void status.refetch()}>Refresh status</button>
      </header>
      <div className="activity-checks">
        {status.data.dependencies.map((check) => (
          <article className="card" key={check.name}>
            <h3>{check.name}</h3>
            <p data-online={check.online}>{check.online ? 'Online' : 'Not responding'}</p>
            {check.name !== 'Worker' ? (
              <small>{check.latencyMs} ms</small>
            ) : (
              <small>
                {check.lastSeenAt
                  ? 'Last seen ' + relative(check.lastSeenAt)
                  : 'No recent heartbeat'}
              </small>
            )}
            <small>Checked {absolute(check.checkedAt, utc)}</small>
            {check.name === 'Worker' && !check.online && (
              <p>Documents will stay queued until the worker is back.</p>
            )}
          </article>
        ))}
      </div>
      <div className="card">
        <h3>Workspace queue</h3>
        <p>
          {status.data.queueBacklog ?? 'Unavailable'}{' '}
          {status.data.queueBacklog === null ? '' : 'queued documents'}
        </p>
      </div>
      <div className="card">
        <h3>Recent service problems</h3>
        {status.data.recentFailures.length ? (
          <ul className="activity-related">
            {status.data.recentFailures.map((item) => (
              <li key={item.id}>
                <p>{item.summary}</p>
                <small>{item.explanation}</small>
              </li>
            ))}
          </ul>
        ) : (
          <p>No recent dependency failures recorded.</p>
        )}
      </div>
    </section>
  );
}
