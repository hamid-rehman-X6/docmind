'use client';
import { Choice } from '@/components/ui/choice';
import { useState } from 'react';
import { usage } from '@docmind/shared/ui';
import { base, useRead, useAction, useWorkspace } from '@/lib/data';
import { request } from '@/lib/api';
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
  const workspace = useWorkspace(id);
  const action = useAction();
  const [days, set] = useState('30'),
    q = useRead(base(id) + '/usage?days=' + days, usage);
  return (
    <>
      <header>
        <h1>Usage</h1>
        {workspace.data && workspace.data.role !== 'member' && (
          <button
            disabled={action.isPending}
            onClick={() =>
              action.mutate(async () => {
                const response = await request(base(id) + '/usage/export.csv?days=' + days);
                const url = URL.createObjectURL(await response.blob());
                try {
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = 'docmind-usage.csv';
                  link.click();
                } finally {
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }
              })
            }
          >
            Export CSV
          </button>
        )}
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
          {q.data.quotaStatus !== 'normal' && (
            <p className="notice" role="status">
              {q.data.quotaStatus === 'exceeded'
                ? 'Monthly quota reached. New chat requests are paused.'
                : 'Monthly quota warning: 80% or more used.'}
            </p>
          )}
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
              <h2>
                {q.data.quota.used.toLocaleString()} / {q.data.quota.quota.toLocaleString()}
              </h2>
              <p>Projected this month {q.data.projectedMonthTokens.toLocaleString()} tokens</p>
              <progress
                aria-label="Quota used"
                value={q.data.quota.used}
                max={q.data.quota.quota}
              />
            </div>
          </div>
          <div className="card">
            <h2>Daily activity</h2>
            <Chart points={q.data.daily} />
          </div>
          {(
            [
              ['By operation', q.data.operations, q.data.operationCosts],
              ['By model', q.data.models, q.data.modelCosts],
            ] as const
          ).map(([title, data, costs]) => (
            <section className="card" key={String(title)}>
              <h2>{String(title)}</h2>
              {Object.entries(data).map(([key, value]) => (
                <p key={key}>
                  {key} · {value.toLocaleString()} tokens / ${(costs[key] ?? 0).toFixed(4)}
                </p>
              ))}
            </section>
          ))}
          {q.data.topUsers && (
            <section className="card">
              <h2>Top users</h2>
              {!q.data.topUsers.length ? (
                <p>No user usage in this range.</p>
              ) : (
                <div
                  className="inspector-table"
                  role="region"
                  aria-label="Usage by user"
                  tabIndex={0}
                >
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">User</th>
                        <th scope="col">Tokens</th>
                        <th scope="col">Estimated cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {q.data.topUsers.map((user) => (
                        <tr key={user.userId}>
                          <td>{user.name}</td>
                          <td>{user.tokens.toLocaleString()}</td>
                          <td>${user.cost.toFixed(4)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}
