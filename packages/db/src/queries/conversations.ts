import { and, eq, inArray } from 'drizzle-orm';
import type { Database } from '../client.ts';
import {
  chunks,
  conversations,
  messages,
  type NewConversation,
  type NewMessage,
} from '../schema/index.ts';
import { conversationInsertSchema, messageInsertSchema } from '../validation.ts';
import { inserted, lockConversation } from './common.ts';

export type CreateConversationInput = Pick<NewConversation, 'userId' | 'title'>;
export type AddMessageInput = Pick<
  NewMessage,
  'role' | 'content' | 'citations' | 'tokensIn' | 'tokensOut'
>;

const newConversation = conversationInsertSchema.pick({ userId: true, title: true });
const newMessage = messageInsertSchema.pick({
  role: true,
  content: true,
  citations: true,
  tokensIn: true,
  tokensOut: true,
});

export async function createConversation(
  db: Database,
  workspaceId: string,
  input: CreateConversationInput,
) {
  const [conversation] = await db
    .insert(conversations)
    .values({ ...newConversation.parse(input), workspaceId })
    .returning();
  return inserted(conversation);
}

export function addMessage(
  db: Database,
  workspaceId: string,
  conversationId: string,
  input: AddMessageInput,
) {
  const message = newMessage.parse(input);
  return db.transaction(async (tx) => {
    await lockConversation(tx, workspaceId, conversationId, 'update');

    if (message.citations?.length) {
      const ids = [...new Set(message.citations.map((citation) => citation.chunkId))];
      const rows = await tx
        .select({ chunkId: chunks.id, documentId: chunks.documentId })
        .from(chunks)
        .where(and(eq(chunks.workspaceId, workspaceId), inArray(chunks.id, ids)))
        .for('key share');
      const documentByChunk = new Map(rows.map((row) => [row.chunkId, row.documentId]));
      if (
        message.citations.some(
          ({ chunkId, documentId }) => documentByChunk.get(chunkId) !== documentId,
        )
      ) {
        throw new Error('Citation chunk and document not found in the workspace.');
      }
    }

    const [row] = await tx
      .insert(messages)
      .values({ ...message, workspaceId, conversationId })
      .returning();
    const saved = inserted(row);
    await tx
      .update(conversations)
      .set({ lastMessageAt: saved.createdAt })
      .where(and(eq(conversations.workspaceId, workspaceId), eq(conversations.id, conversationId)));
    return saved;
  });
}

export function listMessages(db: Database, workspaceId: string, conversationId: string) {
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.workspaceId, workspaceId), eq(messages.conversationId, conversationId)))
    .orderBy(messages.createdAt, messages.id);
}
