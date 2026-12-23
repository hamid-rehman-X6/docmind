import { and, eq, gte, lt, sum } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { usageLogs, type NewUsageLog } from '../schema/index.ts';
import { usageLogInsertSchema } from '../validation.ts';
import { inserted, lockConversation, type Transaction } from './common.ts';

export type RecordUsageInput = Pick<
  NewUsageLog,
  | 'userId'
  | 'conversationId'
  | 'operation'
  | 'model'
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
  tokensIn: true,
  tokensOut: true,
  costUsd: true,
  latencyMs: true,
});

export function recordUsage(db: Database, workspaceId: string, input: RecordUsageInput) {
  return db.transaction((tx) => insertUsageLog(tx, workspaceId, input));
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
