import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../client.ts';
import { conversations } from '../schema/index.ts';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export const positiveLimit = z.int().positive();

export function inserted<Row>(row: Row | undefined): Row {
  if (row === undefined) {
    throw new Error('The insert did not return a row.');
  }
  return row;
}

export async function lockConversation(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  mode: 'key share' | 'update' = 'key share',
) {
  const [row] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.workspaceId, workspaceId), eq(conversations.id, conversationId)))
    .for(mode);

  if (!row) {
    throw new Error('Conversation not found in the workspace.');
  }
}
