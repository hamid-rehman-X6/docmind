import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { documents, workspaces } from '../schema/index.ts';
import { writeDocumentChunks, type DocumentChunkInput } from './chunks.ts';
import { updateDocumentStatus } from './documents.ts';
import { getMonthlyTokenUsage, insertUsageLog, type RecordUsageInput } from './usage.ts';

const activeStatuses = ['queued', 'parsing', 'chunking', 'embedding'] as const;

export async function beginDocumentIngestion(
  db: Database,
  workspaceId: string,
  documentId: string,
) {
  const [row] = await db
    .update(documents)
    .set({
      attempts: sql`${documents.attempts} + 1`,
      errorMessage: null,
      processingStartedAt: sql`coalesce(${documents.processingStartedAt}, now())`,
    })
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.id, documentId),
        inArray(documents.status, activeStatuses),
      ),
    )
    .returning();
  return row;
}

export async function getIngestionQuota(db: Database, workspaceId: string, now: Date) {
  const [workspace] = await db
    .select({ quota: workspaces.monthlyTokenQuota })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!workspace) return undefined;
  const usage = await getMonthlyTokenUsage(db, workspaceId, now);
  return { ...workspace, used: usage.totalTokens };
}

export function finishDocumentIngestion(
  db: Database,
  workspaceId: string,
  documentId: string,
  input: {
    attempt: number;
    chunks: DocumentChunkInput[];
    usage: Omit<RecordUsageInput, 'operation' | 'conversationId'>;
    now: Date;
  },
  options: { recordUsage?: boolean; idForChunk?: (chunkIndex: number) => string } = {},
) {
  return db.transaction(async (tx) => {
    // Serialize quota commits for concurrent documents and lock the workspace before its document.
    const [workspace] = await tx
      .select({ quota: workspaces.monthlyTokenQuota })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('update');
    if (!workspace) return 'discarded';
    const [document] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, workspaceId),
          eq(documents.id, documentId),
          eq(documents.attempts, input.attempt),
          eq(documents.status, 'embedding'),
        ),
      )
      .for('update');
    if (!document) return 'discarded';
    const usage = await getMonthlyTokenUsage(tx, workspaceId, input.now);
    if (usage.totalTokens + input.usage.tokensIn > workspace.quota) return 'quota';

    await writeDocumentChunks(tx, workspaceId, documentId, input.chunks, options.idForChunk);
    await updateDocumentStatus(tx, workspaceId, documentId, 'indexed', null, {
      attempt: input.attempt,
      embeddingModel: input.usage.model,
      indexedAt: input.now,
    });
    if (options.recordUsage !== false)
      await insertUsageLog(tx, workspaceId, { ...input.usage, operation: 'embed' });
    return 'indexed';
  });
}

export async function prepareFailedIngestionRetry(
  db: Database,
  workspaceId: string,
  documentId: string,
) {
  const [row] = await db
    .update(documents)
    .set({ status: 'queued', errorMessage: null, processingStartedAt: null, indexedAt: null })
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.id, documentId),
        eq(documents.status, 'failed'),
      ),
    )
    .returning({ id: documents.id });
  return Boolean(row);
}
