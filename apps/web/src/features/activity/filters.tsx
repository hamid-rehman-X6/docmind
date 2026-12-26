'use client';
import { useEffect, useState } from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { categories, severities, outcomes } from '@docmind/shared/activity-contract';
import { Modal } from '@/components/ui/base';
import { Choice } from '@/components/ui/choice';
import { display } from './timeline';

export type FilterChange = (
  values: Record<string, string>,
  reset?: boolean,
  replace?: boolean,
) => void;

const unfiltered = 'any';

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
  const severity = params.get('severity');
  const minSeverity = params.get('minSeverity');
  const severityChoices = [
    { value: unfiltered, label: 'Any severity' },
    ...severities.map((value) => ({ value, label: display(value) })),
  ];
  const selectedSeverity = severity || (minSeverity ? 'minimum' : unfiltered);
  if (severity?.includes(',')) {
    severityChoices.push({ value: severity, label: 'Selected severities' });
  } else if (minSeverity && !severity) {
    severityChoices.push({ value: 'minimum', label: `${display(minSeverity)} and above` });
  }
  const selectedActor = params.get('actorUserId') || unfiltered;
  const actorChoices = [{ value: unfiltered, label: 'Anyone' }];
  if (actor) actorChoices.push({ value: actor, label: 'Me' });
  for (const person of actors ?? []) {
    if (person.userId !== actor) actorChoices.push({ value: person.userId, label: person.name });
  }
  if (!actorChoices.some((option) => option.value === selectedActor)) {
    actorChoices.push({ value: selectedActor, label: 'Selected member' });
  }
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
        <div className="control">
          <span>Severity</span>
          <Choice
            label="Severity"
            value={selectedSeverity}
            options={severityChoices}
            onValueChange={(value) =>
              change({ severity: value === unfiltered ? '' : value, minSeverity: '' })
            }
          />
        </div>
        <div className="control">
          <span>Outcome</span>
          <Choice
            label="Outcome"
            value={params.get('outcome') || unfiltered}
            options={[
              { value: unfiltered, label: 'Any outcome' },
              ...outcomes.map((value) => ({ value, label: display(value) })),
            ]}
            onValueChange={(value) => change({ outcome: value === unfiltered ? '' : value })}
          />
        </div>
        <div className="control">
          <span>Actor</span>
          <Choice
            label="Actor"
            value={selectedActor}
            options={actorChoices}
            onValueChange={(value) => change({ actorUserId: value === unfiltered ? '' : value })}
          />
        </div>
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
