import { and, count, desc, eq, gte, lt, inArray } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { conversations, memberships, messages, workspaces } from '../schema/index.ts';
import { inserted } from './common.ts';
import { ownConversation } from './conversation-pages.ts';
import { getMonthlyTokenUsage } from './usage.ts';

export type StartChat = {
  userId: string;
  conversationId: string;
  input: { content: string; documentIds?: string[] } | { regenerate: string };
  concurrency: number;
  staleMs: number;
};

export function startChat(db: Database, workspaceId: string, options: StartChat) {
  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .select({ quota: workspaces.monthlyTokenQuota })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('update');
    if (!workspace) return { error: 'missing' } as const;
    const [member] = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, options.userId)));
    if (!member) return { error: 'missing' } as const;
    const condition = ownConversation(workspaceId, options.conversationId, options.userId);
    const [conversation] = await tx.select().from(conversations).where(condition).for('update');
    if (!conversation) return { error: 'missing' } as const;
    const now = new Date();
    const stale = new Date(now.getTime() - options.staleMs);
    const scope = and(eq(messages.workspaceId, workspaceId), eq(messages.status, 'streaming'));
    await tx
      .update(messages)
      .set({ status: 'error' })
      .where(and(scope, lt(messages.updatedAt, stale)));
    const inConversation = and(
      eq(messages.workspaceId, workspaceId),
      eq(messages.conversationId, conversation.id),
    );
    const recent = await tx
      .select()
      .from(messages)
      .where(and(inConversation, inArray(messages.role, ['user', 'assistant'])))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(2);
    if (recent[0]?.status === 'streaming') return { error: 'busy' } as const;
    const regenerate = 'regenerate' in options.input;
    const original = regenerate ? recent[1] : undefined;
    if (
      'regenerate' in options.input &&
      (recent[0]?.id !== options.input.regenerate ||
        recent[0].role !== 'assistant' ||
        original?.role !== 'user')
    ) {
      return { error: 'missing' } as const;
    }
    const monthly = await getMonthlyTokenUsage(tx, workspaceId, now);
    if (monthly.totalTokens >= workspace.quota) {
      return {
        error: 'quota',
        resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
      } as const;
    }
    const [active] = await tx
      .select({ count: count() })
      .from(messages)
      .where(and(scope, gte(messages.updatedAt, stale)));
    if ((active?.count ?? 0) >= options.concurrency) return { error: 'capacity' } as const;

    const documentIds =
      'documentIds' in options.input
        ? options.input.documentIds
        : (original?.documentIds ?? undefined);
    const createdAt = new Date(Math.max(now.getTime(), (recent[0]?.createdAt.getTime() ?? 0) + 1));
    const user =
      original ??
      inserted(
        (
          await tx
            .insert(messages)
            .values({
              workspaceId,
              conversationId: conversation.id,
              role: 'user',
              createdAt,
              documentIds,
              content: 'content' in options.input ? options.input.content : '',
            })
            .returning()
        )[0],
      );
    const values = {
      content: '',
      citations: [],
      status: 'streaming',
      model: null,
      tokensIn: null,
      tokensOut: null,
      latencyMs: null,
      retrievalDebug: null,
      updatedAt: now,
    } as const;
    const assistant = regenerate
      ? (
          await tx
            .update(messages)
            .set({ ...values, citations: [] })
            .where(and(inConversation, eq(messages.id, recent[0]!.id)))
            .returning()
        )[0]
      : (
          await tx
            .insert(messages)
            .values({
              ...values,
              citations: [],
              workspaceId,
              conversationId: conversation.id,
              role: 'assistant',
              createdAt: new Date(createdAt.getTime() + 1),
            })
            .returning()
        )[0];
    await tx.update(conversations).set({ lastMessageAt: createdAt }).where(condition);
    return { assistant: inserted(assistant), user, documentIds } as const;
  });
}
