'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { activityPage, type ActivityItem } from '@docmind/shared/activity-contract';
import { api } from '@/lib/api';
import { base, keys, useRead } from '@/lib/data';
import { Failure, Loading } from '@/components/ui/base';
import Link from 'next/link';
import { Timeline } from './timeline';

const queryPath = (endpoint: string, filters: string, cursor?: string | null, after?: string) => {
  const params = new URLSearchParams(filters);
  if (cursor) params.set('cursor', cursor);
  if (after) params.set('after', after);
  return endpoint + '?' + params;
};
export function Feed({
  endpoint,
  filters,
  home,
  open,
  ownId,
  utc,
  live,
}: {
  endpoint: string;
  filters: string;
  home: string;
  open: (id: string) => void;
  ownId?: string;
  utc: boolean;
  live: boolean;
}) {
  const feed = useInfiniteQuery({
    queryKey: keys.endpoint(queryPath(endpoint, filters)),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api(queryPath(endpoint, filters, pageParam), activityPage),
    getNextPageParam: (page) => page.nextCursor,
  });
  const start = useRef<HTMLDivElement>(null),
    sentinel = useRef<HTMLDivElement>(null);
  const cursor = useRef<string | null>(null);
  const [pending, setPending] = useState<ActivityItem[]>([]),
    [visible, setVisible] = useState<ActivityItem[]>([]);
  const [offline, setOffline] = useState(false),
    [tailError, setTailError] = useState(false);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = feed;
  useEffect(() => {
    if (!sentinel.current || !hasNextPage || isFetchingNextPage) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage();
      },
      { rootMargin: '180px' },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  useEffect(() => {
    function update() {
      setOffline(!navigator.onLine);
    }
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const initial = feed.data?.pages[0]?.latestCursor;
  useEffect(() => {
    if (!live || offline || initial === undefined) return;
    if (!cursor.current) cursor.current = initial;
    let active = true,
      polling = false;
    const tick = async () => {
      if (!active || document.hidden || !navigator.onLine || polling) return;
      polling = true;
      try {
        const after = cursor.current;
        const page = await api(
          queryPath(endpoint, filters, null, after ?? undefined),
          activityPage,
        );
        if (!active) return;
        cursor.current = page.latestCursor ?? after;
        setTailError(false);
        if (!page.items.length) return;
        const items = after ? [...page.items].reverse() : page.items;
        if ((start.current?.getBoundingClientRect().top ?? 0) < 0)
          setPending((rows) => [...items, ...rows]);
        else setVisible((rows) => [...items, ...rows]);
      } catch {
        if (active) setTailError(true);
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(() => void tick(), 4000);
    const visibility = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [endpoint, filters, initial, live, offline]);
  const items = useMemo(
    () =>
      Array.from(
        new Map(
          [...visible, ...(feed.data?.pages.flatMap((page) => page.items) ?? [])].map((item) => [
            item.id,
            item,
          ]),
        ).values(),
      ).sort(
        (left, right) =>
          right.occurredAt.localeCompare(left.occurredAt) || right.id.localeCompare(left.id),
      ),
    [feed.data, visible],
  );
  if (feed.error && !feed.data) return <Failure error={feed.error} retry={feed.refetch} />;
  if (!feed.data) return <Loading />;
  return (
    <div ref={start} className="activity-feed">
      {offline && <p role="status">You’re offline. Previously loaded activity is still here.</p>}
      {tailError && !offline && <p role="status">Live updates are temporarily unavailable.</p>}
      <div className="activity-new" aria-live="polite">
        {pending.length > 0 && (
          <button
            onClick={() => {
              setVisible((rows) => [...pending, ...rows]);
              setPending([]);
              start.current?.scrollIntoView({ block: 'start' });
            }}
          >
            {new Set(pending.map((row) => row.id)).size} new events
          </button>
        )}
      </div>
      {!items.length ? (
        <div className="activity-empty">
          <CircleCheck size={25} />
          <h2>
            {new URLSearchParams(filters).get('minSeverity') === 'warning'
              ? 'No problems found'
              : 'No activity found'}
          </h2>
          <p>New events that match these filters will appear here.</p>
        </div>
      ) : (
        <Timeline {...{ items, home, open, ownId, utc }} />
      )}
      <div ref={sentinel} />
      {hasNextPage && (
        <button disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchingNextPage ? 'Loading events' : 'Load older events'}
        </button>
      )}
      {feed.error && <Failure error={feed.error} retry={feed.refetch} />}
    </div>
  );
}

export function DocumentActivity({ id, documentId }: { id: string; documentId: string }) {
  const filters = 'targetType=document&targetId=' + documentId;
  const data = useRead(base(id) + '/activity?' + filters + '&limit=10', activityPage, (v) =>
    Boolean(v),
  );
  const href = '/w/' + id + '/activity?' + filters;
  if (data.error) return <Failure error={data.error} retry={data.refetch} />;
  if (!data.data) return <Loading />;
  return (
    <section>
      <h2>Document activity</h2>
      {data.data.items.length ? (
        <ul className="activity-related">
          {data.data.items.map((item) => (
            <li key={item.id}>
              <Link href={href + '&event=' + item.id}>{item.summary}</Link>
              {item.explanation && <small>{item.explanation}</small>}
            </li>
          ))}
        </ul>
      ) : (
        <p>No activity recorded for this document yet.</p>
      )}
      <Link href={href}>See all document activity</Link>
    </section>
  );
}
