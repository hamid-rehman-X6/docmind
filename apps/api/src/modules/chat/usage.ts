import { Readable } from 'node:stream';
import {
  countIndexedChunks,
  getMonthlyTokenUsage,
  getUsageLeaders,
  getUsageClock,
  getUsageSummary,
  getWorkspace,
  listUsageExport,
  type Database,
} from '@docmind/db';
import type { usageRange } from '@docmind/shared/ui-requests';
import type { z } from 'zod';
import { BadRequest, NotFound } from '../../errors.ts';

const dayMs = 86_400_000;
type UsageQuery = z.output<typeof usageRange>;
export function usageWindow(query: UsageQuery, now: Date) {
  const to = query.to ? new Date(query.to) : now;
  const from = query.from
    ? new Date(query.from)
    : new Date(to.getTime() - Number(query.days) * dayMs);
  if (to <= from || to.getTime() - from.getTime() > 366 * dayMs)
    throw new BadRequest('Choose an increasing usage range of at most 366 days.');
  return { from, to };
}
export function zeroFill(from: Date, to: Date, days: Record<string, number>) {
  const chart: { date: string; tokens: number }[] = [];
  for (let at = Math.floor(from.getTime() / dayMs) * dayMs; at < to.getTime(); at += dayMs) {
    const date = new Date(at).toISOString().slice(0, 10);
    chart.push({ date, tokens: days[date] ?? 0 });
  }
  return chart;
}
export function monthPace(now: Date, used: number, quota: number) {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return {
    projectedMonthTokens: Math.ceil(
      (used * (end - start)) / Math.max(dayMs, now.getTime() - start),
    ),
    quotaStatus:
      used >= quota
        ? ('exceeded' as const)
        : used >= quota * 0.8
          ? ('warning' as const)
          : ('normal' as const),
    quota: { used, quota, resetsAt: new Date(end).toISOString() },
  };
}

export async function summarize(
  db: Database,
  workspaceId: string,
  query: UsageQuery,
  admin: boolean,
) {
  const now = await getUsageClock(db);
  const { from, to } = usageWindow(query, now);
  const [workspace, monthly, chunks, daily, operations, models, leaders] = await Promise.all([
    getWorkspace(db, workspaceId),
    getMonthlyTokenUsage(db, workspaceId, now),
    countIndexedChunks(db, workspaceId),
    getUsageSummary(db, workspaceId, from, to, 'day'),
    getUsageSummary(db, workspaceId, from, to, 'operation'),
    getUsageSummary(db, workspaceId, from, to, 'model'),
    admin ? getUsageLeaders(db, workspaceId, from, to) : undefined,
  ]);
  if (!workspace) throw new NotFound();
  function entries(rows: typeof daily, measure: 'tokens' | 'cost') {
    return Object.fromEntries(rows.map((row) => [row.key, Number(row[measure])]));
  }
  const breakDown = Object.fromEntries(['embed', 'chat', 'rerank'].map((key) => [key, 0]));
  return {
    tokens: daily.reduce((sum, row) => sum + Number(row.tokens), 0),
    cost: daily.reduce((sum, row) => sum + Number(row.cost), 0),
    chunks,
    daily: zeroFill(from, to, entries(daily, 'tokens')),
    operations: { ...breakDown, ...entries(operations, 'tokens') },
    models: entries(models, 'tokens'),
    operationCosts: { ...breakDown, ...entries(operations, 'cost') },
    modelCosts: entries(models, 'cost'),
    ...monthPace(now, monthly.totalTokens, workspace.monthlyTokenQuota),
    ...(leaders
      ? {
          topUsers: leaders.map((row) => ({
            ...row,
            tokens: Number(row.tokens),
            cost: Number(row.cost),
          })),
        }
      : {}),
    ...(query.groupBy
      ? {
          groups: { day: daily, operation: operations, model: models }[query.groupBy].map(
            ({ key, tokens, cost }) => ({ key, tokens: Number(tokens), cost: Number(cost) }),
          ),
        }
      : {}),
  };
}

export function csvCell(input: string | number | null) {
  let value = String(input ?? '');
  if (/^\s*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"', '""') + '"';
}

export async function usageCsv(db: Database, workspaceId: string, query: UsageQuery) {
  const { from, to } = usageWindow(query, await getUsageClock(db));
  async function* rows() {
    yield 'created_at,user,operation,model,tokens_in,tokens_out,cost_usd\r\n';
    let after: { id: string; at: string } | undefined;
    while (true) {
      const page = await listUsageExport(db, workspaceId, from, to, after);
      for (const row of page)
        yield (
          [row.at, row.user, row.operation, row.model, row.tokensIn, row.tokensOut, row.cost]
            .map(csvCell)
            .join(',') + '\r\n'
        );
      if (page.length < 500) return;
      after = page.at(-1);
    }
  }
  return Readable.from(rows());
}
