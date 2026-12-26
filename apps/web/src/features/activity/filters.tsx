'use client';
import { useEffect, useState } from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { categories, severities, outcomes } from '@docmind/shared/activity-contract';
import { Modal } from '@/components/ui/base';
import { display } from './timeline';

export type FilterChange = (
  values: Record<string, string>,
  reset?: boolean,
  replace?: boolean,
) => void;
export function FilterBar({
  params,
  admin,
  actor,
  actors,
  change,
}: {
  params: URLSearchParams;
  admin: boolean;
  actor?: string;
  actors?: { userId: string; name: string }[];
  change: FilterChange;
}) {
  const value = params.get('q') ?? '';
  const [query, setQuery] = useState(value);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (query === value) return;
    const timer = setTimeout(() => change({ q: query.trim() }, false, true), 350);
    return () => clearTimeout(timer);
  }, [query, value, change]);
  const category = (params.get('category') ?? '').split(',').filter(Boolean);
  const options = admin
    ? categories
    : (['workspace', 'document', 'ingestion', 'chat', 'retrieval'] as const);
  const fields = (
    <>
      <fieldset className="activity-category">
        <legend>Categories</legend>
        {options.map((item) => (
          <label key={item}>
            <input
              type="checkbox"
              checked={category.includes(item)}
              onChange={() =>
                change({
                  category: (category.includes(item)
                    ? category.filter((c) => c !== item)
                    : [...category, item]
                  ).join(','),
                })
              }
            />
            {display(item)}
          </label>
        ))}
      </fieldset>
      <div className="activity-filter-grid">
        <label>
          Severity
          <select
            value={params.get('severity') ?? ''}
            onChange={(e) => change({ severity: e.target.value, minSeverity: '' })}
          >
            <option value="">Any severity</option>
            {severities.map((s) => (
              <option key={s} value={s}>
                {display(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Outcome
          <select
            value={params.get('outcome') ?? ''}
            onChange={(e) => change({ outcome: e.target.value })}
          >
            <option value="">Any outcome</option>
            {outcomes.map((s) => (
              <option key={s} value={s}>
                {display(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Actor
          <select
            value={params.get('actorUserId') ?? ''}
            onChange={(e) => change({ actorUserId: e.target.value })}
          >
            <option value="">Anyone</option>
            {actor && <option value={actor}>Me</option>}
            {actors
              ?.filter((person) => person.userId !== actor)
              .map((person) => (
                <option key={person.userId} value={person.userId}>
                  {person.name}
                </option>
              ))}
            {params.get('actorUserId') &&
              params.get('actorUserId') !== actor &&
              !actors?.some((person) => person.userId === params.get('actorUserId')) && (
                <option value={params.get('actorUserId')!}>Selected member</option>
              )}
          </select>
        </label>
        {(['from', 'to'] as const).map((key) => (
          <label key={key}>
            {key === 'from' ? 'From (UTC)' : 'Before (UTC)'}
            <input
              type="date"
              value={params.get(key)?.slice(0, 10) ?? ''}
              onChange={(e) =>
                change({ [key]: e.target.value ? e.target.value + 'T00:00:00.000Z' : '' })
              }
            />
          </label>
        ))}
      </div>
    </>
  );
  const presets: { label: string; values: Record<string, string> }[] = [
    { label: 'Everything', values: {} },
    {
      label: 'Problems only',
      values: { minSeverity: 'warning', from: new Date(Date.now() - 604800000).toISOString() },
    },
    { label: 'Document processing', values: { category: 'document,ingestion' } },
    { label: 'Chat', values: { category: 'chat' } },
    ...(admin ? [{ label: 'Security', values: { category: 'security' } }] : []),
    ...(actor ? [{ label: 'My activity', values: { actorUserId: actor } }] : []),
  ];
  return (
    <section aria-label="Activity filters" className="activity-filters">
      <div className="activity-presets">
        {presets.map((preset) => (
          <button
            key={preset.label}
            aria-pressed={
              params.get('preset') === preset.label ||
              (!params.get('preset') && !params.size && preset.label === 'Everything')
            }
            onClick={() => {
              setQuery('');
              change({ ...preset.values, preset: preset.label }, true);
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className="activity-search-row">
        <label className="activity-search">
          <Search size={18} />
          <input
            aria-label="Search activity"
            placeholder="Search activity"
            value={query}
            maxLength={150}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button className="activity-mobile-filters" onClick={() => setSheet(true)}>
          <SlidersHorizontal size={16} />
          Filters
        </button>
      </div>
      <details className="activity-desktop-filters">
        <summary>More filters</summary>
        {fields}
      </details>
      {sheet && (
        <Modal placement="bottom" title="Activity filters" open close={() => setSheet(false)}>
          {fields}
          <button onClick={() => setSheet(false)}>Done</button>
        </Modal>
      )}
    </section>
  );
}
