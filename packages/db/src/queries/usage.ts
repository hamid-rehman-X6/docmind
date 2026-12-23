import { and, count, desc, eq, gte, lt, sql, sum } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { chunks, documents, usageLogs, users, type NewUsageLog } from '../schema/index.ts';
import { usageLogInsertSchema } from '../validation.ts';
import { inserted, lockConversation, type Transaction } from './common.ts';

export type RecordUsageInput = Pick<
  NewUsageLog,
  | 'userId'
  | 'conversationId'
  | 'operation'
  | 'model'
  | 'detail'
  | 'tokensIn'
  | 'tokensOut'
  | 'costUsd'
  | 'latencyMs'
>;

const newUsageLog = usageLogInsertSchema.pick({
  userId: true,
  conversationId: true,
  operation: true,
  model: true,
  detail: true,
  tokensIn: true,
  tokensOut: true,
  costUsd: true,
  latencyMs: true,
});

export function recordUsage(db: Database, workspaceId: string, input: RecordUsageInput) {
  return db.transaction((tx) => insertUsageLog(tx, workspaceId, input));
}

export async function getUsageClock(db: Database) {
  const [row] = await db.execute<{ millis: number }>(
    sql`select (extract(epoch from clock_timestamp()) * 1000)::float8 as millis`,
  );
  return new Date(Math.ceil(row!.millis));
}

export async function insertUsageLog(
  tx: Transaction,
  workspaceId: string,
  input: RecordUsageInput,
) {
  const usage = newUsageLog.parse(input);
  if (usage.conversationId) {
    await lockConversation(tx, workspaceId, usage.conversationId);
  }
  const [row] = await tx
    .insert(usageLogs)
    .values({ ...usage, workspaceId })
    .returning();
  return inserted(row);
}

export async function getMonthlyTokenUsage(
  db: Pick<Database, 'select'>,
  workspaceId: string,
  now = new Date(),
) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 1));
  const [usage] = await db
    .select({ tokensIn: sum(usageLogs.tokensIn), tokensOut: sum(usageLogs.tokensOut) })
    .from(usageLogs)
    .where(
      and(
        eq(usageLogs.workspaceId, workspaceId),
        gte(usageLogs.createdAt, start),
        lt(usageLogs.createdAt, end),
      ),
    );

  const tokensIn = Number(usage?.tokensIn ?? 0);
  const tokensOut = Number(usage?.tokensOut ?? 0);
  return { tokensIn, tokensOut, totalTokens: tokensIn + tokensOut };
}

export function getUsageSummary(
  db: Database,
  workspaceId: string,
  from: Date,
  to: Date,
  groupBy: 'day' | 'operation' | 'model',
) {
  const key =
    groupBy === 'day'
      ? sql<string>`to_char(${usageLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
      : groupBy === 'operation'
        ? usageLogs.operation
        : usageLogs.model;
  return db
    .select({
      key,
      tokens: sql<string>`sum(${usageLogs.tokensIn}::bigint + ${usageLogs.tokensOut})`,
      cost: sum(usageLogs.costUsd),
    })
    .from(usageLogs)
    .where(
      and(
        eq(usageLogs.workspaceId, workspaceId),
        gte(usageLogs.createdAt, from),
        lt(usageLogs.createdAt, to),
      ),
    )
    .groupBy(key)
    .orderBy(key);
}

export async function countIndexedChunks(db: Database, workspaceId: string) {
  const [row] = await db
    .select({ count: count() })
    .from(chunks)
    .innerJoin(
      documents,
      and(eq(documents.workspaceId, chunks.workspaceId), eq(documents.id, chunks.documentId)),
    )
    .where(and(eq(chunks.workspaceId, workspaceId), eq(documents.status, 'indexed')));
  return row?.count ?? 0;
}

export function getUsageLeaders(db: Database, workspaceId: string, from: Date, to: Date) {
  const tokens = sql<string>`sum(${usageLogs.tokensIn}::bigint + ${usageLogs.tokensOut})`;
  return db
    .select({ userId: users.id, name: users.name, tokens, cost: sum(usageLogs.costUsd) })
    .from(usageLogs)
    .innerJoin(users, eq(users.id, usageLogs.userId))
    .where(
      and(
        eq(usageLogs.workspaceId, workspaceId),
        gte(usageLogs.createdAt, from),
        lt(usageLogs.createdAt, to),
      ),
    )
    .groupBy(users.id, users.name)
    .orderBy(desc(tokens), users.id)
    .limit(10);
}

export function listUsageExport(
  db: Database,
  workspaceId: string,
  from: Date,
  to: Date,
  after?: { id: string; at: string },
) {
  return db
    .select({
      id: usageLogs.id,
      at: sql<string>`to_char(${usageLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      user: users.name,
      operation: usageLogs.operation,
      model: usageLogs.model,
      tokensIn: usageLogs.tokensIn,
      tokensOut: usageLogs.tokensOut,
      cost: usageLogs.costUsd,
    })
    .from(usageLogs)
    .leftJoin(users, eq(users.id, usageLogs.userId))
    .where(
      and(
        eq(usageLogs.workspaceId, workspaceId),
        gte(usageLogs.createdAt, from),
        lt(usageLogs.createdAt, to),
        after
          ? sql`(${usageLogs.createdAt},${usageLogs.id}) > (${after.at}::timestamptz,${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(usageLogs.createdAt, usageLogs.id)
    .limit(500);
}
