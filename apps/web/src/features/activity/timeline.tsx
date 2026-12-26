'use client';
import { memo, useMemo, type KeyboardEvent } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  ShieldAlert,
} from 'lucide-react';
import type { ActivityItem } from '@docmind/shared/activity-contract';

const icons = {
  debug: CircleDot,
  info: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle,
  critical: ShieldAlert,
};
export const display = (label: string) =>
  label.charAt(0).toUpperCase() + label.slice(1).replaceAll('_', ' ');
const numberFormat = new Intl.NumberFormat();
export function relative(value: string) {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (Math.abs(seconds) < 60) return format.format(seconds, 'second');
  if (Math.abs(seconds) < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (Math.abs(seconds) < 86400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86400), 'day');
}
export function absolute(value: string, utc: boolean, day = false) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: day ? 'full' : 'medium',
    ...(day ? {} : { timeStyle: 'long' }),
    timeZone: utc ? 'UTC' : undefined,
  }).format(new Date(value));
}

function targetLink(item: ActivityItem, home: string, ownId?: string) {
  if (item.action.endsWith('.deleted')) return;
  if (
    item.targetType === 'document' &&
    item.targetId &&
    item.action !== 'document.upload.expired_cleaned'
  )
    return home + '/documents/' + item.targetId;
  if (item.targetType === 'conversation' && item.targetId && item.actorUserId === ownId)
    return home + '/chat/' + item.targetId;
  if (item.targetType === 'member') return home + '/members';
  if (item.targetType === 'workspace') return home;
}
function Summary({ item, home, ownId }: { item: ActivityItem; home: string; ownId?: string }) {
  const target = item.targetLabel;
  const link = targetLink(item, home, ownId);
  if (!target) return <>{item.summary}</>;
  const index = item.summary.lastIndexOf(target);
  const head = index < 0 ? item.summary : item.summary.slice(0, index);
  const actorIndex = head.indexOf(item.actorLabel);
  return (
    <>
      {actorIndex < 0 ? (
        head
      ) : (
        <>
          {head.slice(0, actorIndex)}
          <strong>{item.actorLabel}</strong>
          {head.slice(actorIndex + item.actorLabel.length)}
        </>
      )}
      {index >= 0 && (
        <>
          {link ? <Link href={link}>{target}</Link> : <strong>{target}</strong>}
          {item.summary.slice(index + target.length)}
        </>
      )}
    </>
  );
}

const TimelineRow = memo(function TimelineRow({
  item,
  home,
  ownId,
  open,
  utc,
}: {
  item: ActivityItem;
  home: string;
  ownId?: string;
  open: (id: string) => void;
  utc: boolean;
}) {
  const Icon = icons[item.severity];
  return (
    <li className="activity-entry" data-severity={item.severity}>
      <span className="activity-icon" aria-hidden="true">
        <Icon size={18} />
      </span>
      <div className="activity-entry-main">
        <div className="activity-meta">
          <span className="activity-tag">{display(item.category)}</span>
          <span className="activity-level">{display(item.severity)}</span>
          <span>{display(item.outcome)}</span>
          {item.durationMs != null && <span>{numberFormat.format(item.durationMs)} ms</span>}
        </div>
        <p>
          <Summary item={item} home={home} ownId={ownId} />
        </p>
        {item.explanation && (
          <div className="activity-explanation">
            <p>{item.explanation}</p>
            {item.hint && <small>{item.hint}</small>}
          </div>
        )}
      </div>
      <div className="activity-entry-end">
        <time
          title={absolute(item.occurredAt, utc)}
          dateTime={new Date(item.occurredAt).toISOString()}
        >
          {relative(item.occurredAt)}
        </time>
        <button
          className="activity-event-button"
          onClick={() => open(item.id)}
          aria-label={'View event details. ' + item.summary}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </li>
  );
});

export function Timeline({
  items,
  home,
  ownId,
  open,
  utc,
}: {
  items: ActivityItem[];
  home: string;
  ownId?: string;
  open: (id: string) => void;
  utc: boolean;
}) {
  const days = useMemo(() => {
    const byDay = new Map<string, ActivityItem[]>();
    for (const row of items) {
      const day = absolute(row.occurredAt, utc, true);
      byDay.set(day, [...(byDay.get(day) ?? []), row]);
    }
    return [...byDay];
  }, [items, utc]);
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || !['j', 'k'].includes(e.key)) return;
    const targets = [
      ...e.currentTarget.querySelectorAll<HTMLButtonElement>('.activity-event-button'),
    ];
    const index = targets.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    targets[Math.max(0, Math.min(targets.length - 1, index + (e.key === 'j' ? 1 : -1)))]?.focus();
  }
  return (
    <div
      className="activity-timeline"
      aria-label="Workspace events"
      role="region"
      tabIndex={0}
      onKeyDown={navigate}
    >
      {days.map(([day, rows]) => (
        <section key={day} className="activity-day">
          <h2>{day}</h2>
          <ol>
            {rows.map((item) => (
              <TimelineRow key={item.id} {...{ item, home, ownId, open, utc }} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
