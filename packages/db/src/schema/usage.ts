import {
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from './accounts.ts';
import { timestamps } from './columns.ts';
import { conversations } from './conversations.ts';

export const usageOperation = pgEnum('usage_operation', ['embed', 'chat', 'rerank']);

export const usageLogs = pgTable(
  'usage_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id'),
    operation: usageOperation('operation').notNull(),
    model: text('model').notNull(),
    detail: text('detail'),
    tokensIn: integer('tokens_in').notNull(),
    tokensOut: integer('tokens_out').notNull(),
    costUsd: numeric('cost_usd').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    ...timestamps(),
  },
  (table) => [
    // The migration sets only conversation_id to NULL. Drizzle cannot express a column list.
    foreignKey({
      name: 'usage_logs_workspace_conversation_fk',
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversations.workspaceId, conversations.id],
    }).onDelete('set null'),
    index('usage_logs_workspace_created_at_idx').on(table.workspaceId, table.createdAt),
  ],
);

export type UsageLog = typeof usageLogs.$inferSelect;
export type NewUsageLog = typeof usageLogs.$inferInsert;
