import { and, desc, eq, gte, inArray, sql, type SQLWrapper } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { conversations, messages, type NewMessage } from '../schema/index.ts';

type Cursor = { at: string; id: string };
export type TimelinePage = { limit: number; cursor?: Cursor };

export function ownConversation(workspaceId: string, conversationId: string, userId: string) {
  return and(
    eq(conversations.workspaceId, workspaceId),
    eq(conversations.id, conversationId),
    eq(conversations.userId, userId),
  );
}

function after(at: SQLWrapper, id: SQLWrapper, cursor?: Cursor) {
  return cursor ? sql`(${at}, ${id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : undefined;
}
function timestampText(column: SQLWrapper) {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}
export function timelineCursor(row: { at: string; id: string }) {
  return Buffer.from(JSON.stringify({ at: row.at, id: row.id })).toString('base64url');
}

export async function listConversations(
  db: Database,
  workspaceId: string,
  userId: string,
  page: TimelinePage & { q?: string },
) {
  const rows = await db
    .select({
      id: conversations.id,
      title: conversations.title,
      at: timestampText(conversations.lastMessageAt),
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.workspaceId, workspaceId),
        eq(conversations.userId, userId),
        page.q ? sql`strpos(lower(${conversations.title}), lower(${page.q})) > 0` : undefined,
        after(conversations.lastMessageAt, conversations.id, page.cursor),
      ),
    )
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(page.limit + 1);
  return {
    conversations: rows.slice(0, page.limit).map(({ id, title }) => ({ id, title })),
    nextCursor: rows.length > page.limit ? timelineCursor(rows[page.limit - 1]!) : null,
  };
}

export async function renameConversation(
  db: Database,
  workspaceId: string,
  conversationId: string,
  userId: string,
  title: string,
) {
  const [row] = await db
    .update(conversations)
    .set({ title })
    .where(ownConversation(workspaceId, conversationId, userId))
    .returning();
  return row;
}

export async function deleteConversation(
  db: Database,
  workspaceId: string,
  conversationId: string,
  userId: string,
  staleMs = 600_000,
) {
  return db.transaction(async (tx) => {
    const condition = ownConversation(workspaceId, conversationId, userId);
    const [row] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(condition)
      .for('update');
    if (!row) return 'missing';
    const [active] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.conversationId, conversationId),
          eq(messages.status, 'streaming'),
          gte(messages.updatedAt, new Date(Date.now() - staleMs)),
        ),
      )
      .limit(1);
    if (active) return 'busy';
    await tx.delete(conversations).where(condition);
    return 'deleted';
  });
}

export async function getConversationWithMessages(
  db: Database,
  workspaceId: string,
  conversationId: string,
  userId: string,
  page: TimelinePage,
  debug = false,
) {
  const [row] = await db
    .select({ id: conversations.id, title: conversations.title })
    .from(conversations)
    .where(ownConversation(workspaceId, conversationId, userId));
  if (!row) return;
  const rows = await db
    .select({
      id: messages.id,
      role: messages.role,
      status: messages.status,
      content: messages.content,
      citations: messages.citations,
      at: timestampText(messages.createdAt),
      ...(debug ? { retrievalDebug: messages.retrievalDebug } : {}),
    })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.conversationId, conversationId),
        inArray(messages.role, ['user', 'assistant']),
        after(messages.createdAt, messages.id, page.cursor),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(page.limit + 1);
  const items = rows.slice(0, page.limit);
  return {
    ...row,
    messages: items.reverse(),
    nextCursor: rows.length > page.limit ? timelineCursor(rows[page.limit - 1]!) : null,
  };
}

export async function listRecentMessages(
  db: Database,
  workspaceId: string,
  conversationId: string,
  beforeId: string,
  limit: number,
) {
  const [before] = await db
    .select({ at: timestampText(messages.createdAt), id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.conversationId, conversationId),
        eq(messages.id, beforeId),
      ),
    );
  if (!before) return [];
  return db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.conversationId, conversationId),
        eq(messages.status, 'complete'),
        inArray(messages.role, ['user', 'assistant']),
        after(messages.createdAt, messages.id, before),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit);
}

export async function getMessageTrace(
  db: Database,
  workspaceId: string,
  userId: string,
  messageId: string,
) {
  const [row] = await db
    .select({
      trace: messages.retrievalDebug,
      tokensIn: messages.tokensIn,
      tokensOut: messages.tokensOut,
    })
    .from(messages)
    .innerJoin(
      conversations,
      and(
        eq(conversations.workspaceId, messages.workspaceId),
        eq(conversations.id, messages.conversationId),
      ),
    )
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.id, messageId),
        eq(messages.role, 'assistant'),
        eq(conversations.userId, userId),
      ),
    );
  return row;
}

type MessageUpdate = Pick<
  NewMessage,
  | 'content'
  | 'citations'
  | 'status'
  | 'tokensIn'
  | 'tokensOut'
  | 'model'
  | 'latencyMs'
  | 'retrievalDebug'
>;
export async function updateMessage(
  db: Database,
  workspaceId: string,
  conversationId: string,
  messageId: string,
  attemptAt: Date,
  update: MessageUpdate,
) {
  const [row] = await db
    .update(messages)
    .set(update)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.conversationId, conversationId),
        eq(messages.id, messageId),
        eq(messages.status, 'streaming'),
        eq(messages.updatedAt, attemptAt),
      ),
    )
    .returning({ id: messages.id });
  return row;
}
