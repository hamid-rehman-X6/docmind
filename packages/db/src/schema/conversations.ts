import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from './accounts.ts';
import { timestamps } from './columns.ts';

export const messageRole = pgEnum('message_role', ['user', 'assistant', 'system']);
export const messageStatus = pgEnum('message_status', [
  'streaming',
  'complete',
  'stopped',
  'error',
]);

export type Citation = {
  index?: number;
  filename?: string;
  chunkId: string;
  documentId: string;
  page: number | null;
  snippet: string;
};

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).defaultNow().notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('conversations_workspace_id_key').on(table.workspaceId, table.id),
    index('conversations_workspace_activity_idx').on(
      table.workspaceId,
      table.lastMessageAt.desc(),
      table.id.desc(),
    ),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    content: text('content').notNull(),
    citations: jsonb('citations').$type<Citation[]>().default([]).notNull(),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    status: messageStatus('status').default('complete').notNull(),
    model: text('model'),
    latencyMs: integer('latency_ms'),
    retrievalDebug: jsonb('retrieval_debug').$type<RetrievalDebug>(),
    documentIds: uuid('document_ids').array(),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'messages_workspace_conversation_fk',
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversations.workspaceId, conversations.id],
    }).onDelete('cascade'),
    index('messages_conversation_created_at_idx').on(table.conversationId, table.createdAt),
    index('messages_workspace_status_idx').on(table.workspaceId, table.status),
  ],
);

export type Conversation = typeof conversations.$inferSelect;
export type NewConversation = typeof conversations.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type RetrievalDebug = {
  timings: Record<string, number>;
  candidates: { chunkId: string; score: number; similarity?: number; rank?: number }[];
};
