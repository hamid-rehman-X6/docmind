'use client';
import { Choice } from '@/components/ui/choice';
import { useState } from 'react';
import { usage } from '@docmind/shared/ui';
import { base, useRead, useWorkspace } from '@/lib/data';
import { Failure, Loading } from '@/components/ui/base';
export function Chart({ points }: { points: { date: string; tokens: number }[] }) {
  const max = Math.max(1, ...points.map((d) => d.tokens));
  return (
    <div className="bars" role="img" aria-label={'Daily token usage, peak ' + max + ' tokens'}>
      {points.map((d) => (
        <i
          key={d.date}
          title={d.date + ': ' + d.tokens}
          style={{ height: (d.tokens / max) * 100 + '%' }}
        />
      ))}
    </div>
  );
}
export function Usage({ id }: { id: string }) {
  const [days, set] = useState('30'),
    q = useRead(base(id) + '/usage?days=' + days, usage),
    w = useWorkspace(id);
  return (
    <>
      <header>
        <h1>Usage</h1>
        <Choice
          label="Date range"
          value={days}
          onValueChange={set}
          options={[
            { value: '7', label: 'Last 7 days' },
            { value: '30', label: 'Last 30 days' },
          ]}
        />
      </header>
      {q.error ? (
        <Failure error={q.error} retry={q.refetch} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <>
          <div className="grid3">
            <div className="card">
              <small>Tokens</small>
              <h2>{q.data.tokens.toLocaleString()}</h2>
            </div>
            <div className="card">
              <small>Estimated cost</small>
              <h2>${q.data.cost.toFixed(3)}</h2>
            </div>
            <div className="card">
              <small>Monthly quota</small>
              <h2>{w.data?.monthlyTokenQuota.toLocaleString()}</h2>
              <progress
                aria-label="Quota used"
                value={q.data.tokens}
                max={w.data?.monthlyTokenQuota}
              />
            </div>
          </div>
          <div className="card">
            <h2>Daily activity</h2>
            <Chart points={q.data.daily} />
          </div>
          {(
            [
              ['By operation', q.data.operations],
              ['By model', q.data.models],
            ] as const
          ).map(([title, data]) => (
            <section className="card" key={String(title)}>
              <h2>{String(title)}</h2>
              {Object.entries(data).map(([key, value]) => (
                <p key={key}>
                  {key} · {value.toLocaleString()} tokens
                </p>
              ))}
            </section>
          ))}
        </>
      )}
    </>
  );
}
