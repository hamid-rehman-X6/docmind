import { and, cosineDistance, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { chunks, documents, type NewChunk } from '../schema/index.ts';
import { chunkInsertSchema, embeddingSchema } from '../validation.ts';
import { positiveLimit, type Transaction } from './common.ts';

export type DocumentChunkInput = Pick<
  NewChunk,
  'chunkIndex' | 'content' | 'pageNumber' | 'sectionHeading' | 'tokenCount' | 'embedding'
>;

const newChunk = chunkInsertSchema.pick({
  chunkIndex: true,
  content: true,
  pageNumber: true,
  sectionHeading: true,
  tokenCount: true,
  embedding: true,
});

const insertBatchSize = 500;

export async function writeDocumentChunks(
  tx: Transaction,
  workspaceId: string,
  documentId: string,
  replacements: readonly DocumentChunkInput[],
) {
  const rows = replacements.map((chunk) => ({ ...newChunk.parse(chunk), workspaceId, documentId }));

  await tx
    .delete(chunks)
    .where(and(eq(chunks.workspaceId, workspaceId), eq(chunks.documentId, documentId)));
  for (let index = 0; index < rows.length; index += insertBatchSize) {
    await tx.insert(chunks).values(rows.slice(index, index + insertBatchSize));
  }
  return rows.length;
}

export function replaceDocumentChunks(
  db: Database,
  workspaceId: string,
  documentId: string,
  replacements: readonly DocumentChunkInput[],
) {
  return db.transaction(async (tx) => {
    // Serialize replacements for the same document, including when it has no chunks yet.
    const [document] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
      .for('update');
    if (!document) {
      throw new Error('Document not found in the workspace.');
    }

    return writeDocumentChunks(tx, workspaceId, documentId, replacements);
  });
}

export function searchChunksByVector(
  db: Database,
  workspaceId: string,
  embedding: number[],
  limit: number,
) {
  const distance = cosineDistance(chunks.embedding, embeddingSchema.parse(embedding));
  return db
    .select({ ...getTableColumns(chunks), distance })
    .from(chunks)
    .where(eq(chunks.workspaceId, workspaceId))
    .orderBy(distance)
    .limit(positiveLimit.parse(limit));
}

export function searchChunksByKeyword(
  db: Database,
  workspaceId: string,
  queryText: string,
  limit: number,
) {
  // PostgreSQL full-text expressions use parameters and the same configuration as search_vector.
  const query = sql`plainto_tsquery('english', ${queryText})`;
  const rank = sql<number>`ts_rank(${chunks.searchVector}, ${query})`;
  return db
    .select({ ...getTableColumns(chunks), rank })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, workspaceId), sql`${chunks.searchVector} @@ ${query}`))
    .orderBy(desc(rank), chunks.id)
    .limit(positiveLimit.parse(limit));
}
