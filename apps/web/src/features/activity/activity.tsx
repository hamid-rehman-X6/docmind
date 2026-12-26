'use client';
import { useCallback, useState } from 'react';
import { z } from 'zod';
import { member } from '@docmind/shared/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Activity as ActivityIcon, Download, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { activityPage, activitySummary, systemStatus } from '@docmind/shared/activity-contract';
import { base, useMe, useRead } from '@/lib/data';
import { request } from '@/lib/api';
import { Choice } from '@/components/ui/choice';
import { EventDrawer, StatusPanel } from './details';
import { FilterBar, type FilterChange } from './filters';
import { Feed } from './feed';

const keys = [
  'category',
  'severity',
  'minSeverity',
  'outcome',
  'actorUserId',
  'targetType',
  'targetId',
  'correlationId',
  'q',
  'from',
  'to',
  'action',
];
export function Activity({ id }: { id: string }) {
  const router = useRouter(),
    path = usePathname(),
    url = useSearchParams(),
    me = useMe();
  const role = me.data?.workspaces.find((ws) => ws.id === id)?.role;
  const admin = role === 'admin' || role === 'owner';
  const home = '/w/' + id,
    params = new URLSearchParams(url.toString());
  const tab = admin && params.get('tab') === 'status' ? 'status' : 'feed';
  const latest = params.get('latest') === '1';
  const [live, setLive] = useState(true),
    [utc, setUtc] = useState(false),
    [exporting, setExporting] = useState(false);
  const endpoint = base(id) + '/activity';
  const summary = useRead(endpoint + '/summary', activitySummary);
  const members = useRead(
    base(id) + '/members',
    z.object({ members: member.array() }),
    undefined,
    admin,
  );
  const status = useRead(base(id) + '/admin/system-status', systemStatus, undefined, admin);
  const change = useCallback<FilterChange>(
    (values, reset, replace) => {
      const next = new URLSearchParams(url.toString());
      if (reset) for (const key of [...keys, 'preset', 'event', 'tab']) next.delete(key);
      if (!('preset' in values) && keys.some((key) => key in values)) next.delete('preset');
      for (const [key, value] of Object.entries(values)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      const href = path + (next.size ? '?' + next.toString() : '');
      if (replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [router, path, url],
  );
  const open = useCallback((id: string) => change({ event: id }), [change]);
  const filters = new URLSearchParams();
  for (const key of keys) {
    const value = params.get(key);
    if (value) filters.set(key, value);
  }
  const failure = useRead(
    endpoint + '?' + filters.toString() + '&limit=1',
    activityPage,
    undefined,
    latest,
  );
  const event = params.get('event') ?? (latest ? failure.data?.items[0]?.id : undefined);
  async function save(format: 'csv' | 'json') {
    const query = new URLSearchParams(filters);
    query.set('format', format);
    setExporting(true);
    try {
      const response = await request(endpoint + '/export?' + query);
      const href = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = href;
      link.download = 'docmind-activity.' + format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Activity export failed.');
    } finally {
      setExporting(false);
    }
  }
  const metrics: { label: string; value: number | undefined; filter: Record<string, string> }[] = [
    { label: 'Errors', value: summary.data?.errors, filter: { minSeverity: 'error' } },
    { label: 'Warnings', value: summary.data?.warnings, filter: { severity: 'warning' } },
    {
      label: 'Documents processed',
      value: summary.data?.indexed,
      filter: { action: 'ingestion.indexed' },
    },
    {
      label: 'Questions answered',
      value: summary.data?.answered,
      filter: { action: 'chat.message.answered' },
    },
  ];
  return (
    <div className="activity-page">
      <header className="activity-header">
        <div>
          <h1>Activity</h1>
          <p>See what happened in this workspace and follow up on problems.</p>
        </div>
        <div className="activity-controls">
          {admin && (
            <button
              className="activity-status-link"
              onClick={() => change({ tab: tab === 'status' ? '' : 'status' })}
            >
              <ActivityIcon size={16} />
              {!status.data
                ? 'System status'
                : status.data.dependencies.every((v) => v.online)
                  ? 'All services online'
                  : 'Service attention needed'}
            </button>
          )}
          <button onClick={() => setLive((v) => !v)} aria-pressed={live}>
            <RefreshCw size={15} />
            Live
          </button>
          <button onClick={() => setUtc((v) => !v)} aria-pressed={utc}>
            UTC
          </button>
          {admin && (
            <Choice
              label={exporting ? 'Exporting' : 'Export'}
              value="none"
              onValueChange={(format) => {
                if (!exporting && (format === 'csv' || format === 'json')) void save(format);
              }}
              options={[
                { value: 'none', label: 'Export' },
                { value: 'csv', label: 'Download CSV' },
                { value: 'json', label: 'Download JSON' },
              ]}
            />
          )}
          {exporting && (
            <span role="status">
              <Download size={15} />
              Preparing export
            </span>
          )}
        </div>
      </header>
      {admin && (
        <nav aria-label="Activity views" className="activity-views">
          <button
            aria-current={tab === 'feed' ? 'page' : undefined}
            onClick={() => change({ tab: '' })}
          >
            Timeline
          </button>
          <button
            aria-current={tab === 'status' ? 'page' : undefined}
            onClick={() => change({ tab: 'status' })}
          >
            System status
          </button>
        </nav>
      )}
      {tab === 'status' ? (
        <StatusPanel id={id} utc={utc} />
      ) : (
        <>
          <section aria-label="Activity in the last 24 hours" className="activity-counts">
            <p>Last 24 hours</p>
            {metrics.map((metric) => (
              <button
                key={metric.label}
                onClick={() =>
                  change(
                    {
                      ...metric.filter,
                      from: new Date(Date.now() - 86400000).toISOString(),
                    },
                    true,
                  )
                }
              >
                <span>{metric.label}</span>
                <strong>{metric.value?.toLocaleString() ?? '–'}</strong>
              </button>
            ))}
            {summary.error && <button onClick={() => void summary.refetch()}>Retry summary</button>}
          </section>
          <FilterBar
            key={'search:' + (params.get('q') ?? '')}
            params={params}
            admin={admin}
            actor={me.data?.user.id}
            actors={members.data?.members}
            change={change}
          />
          <Feed
            key={'feed:' + filters.toString()}
            {...{ endpoint, home, open, utc, live }}
            filters={filters.toString()}
            ownId={me.data?.user.id}
          />
        </>
      )}
      {event && (
        <EventDrawer
          id={id}
          eventId={event}
          admin={admin}
          utc={utc}
          close={() => change({ event: '', latest: '' })}
          open={open}
          filter={(targetType, targetId) => change({ targetType, targetId }, true)}
        />
      )}
    </div>
  );
}
