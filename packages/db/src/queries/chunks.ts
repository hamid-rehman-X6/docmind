import { and, cosineDistance, desc, eq, gt, inArray, sql } from 'drizzle-orm';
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
  idForChunk?: (chunkIndex: number) => string,
) {
  const rows = replacements.map((chunk) => ({
    ...newChunk.parse(chunk),
    workspaceId,
    documentId,
    id: idForChunk?.(chunk.chunkIndex),
  }));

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
  documentIds?: string[],
  embeddingModel?: string,
) {
  const distance = cosineDistance(chunks.embedding, embeddingSchema.parse(embedding));
  return (
    db
      .select({
        ...retrievalColumns,
        distance: sql<number>`${distance}`,
        similarity: sql<number>`1 - (${distance})`,
      })
      .from(chunks)
      .innerJoin(documents, documentJoin)
      .where(
        and(
          indexedScope(workspaceId, documentIds),
          embeddingModel ? eq(documents.embeddingModel, embeddingModel) : undefined,
        ),
      )
      // Score the already scoped candidates exactly so other tenants cannot exhaust an ANN scan.
      .orderBy(sql`(${distance}) + 0`, chunks.id)
      .limit(positiveLimit.parse(limit))
  );
}

export function searchChunksByKeyword(
  db: Database,
  workspaceId: string,
  queryText: string,
  limit: number,
  documentIds?: string[],
) {
  // PostgreSQL full-text expressions use parameters and the same configuration as search_vector.
  const query = sql`plainto_tsquery('english', ${queryText})`;
  const rank = sql<number>`ts_rank(${chunks.searchVector}, ${query})`;
  return db
    .select({ ...retrievalColumns, rank })
    .from(chunks)
    .innerJoin(documents, documentJoin)
    .where(and(indexedScope(workspaceId, documentIds), sql`${chunks.searchVector} @@ ${query}`))
    .orderBy(desc(rank), chunks.id)
    .limit(positiveLimit.parse(limit));
}

const documentJoin = and(
  eq(documents.workspaceId, chunks.workspaceId),
  eq(documents.id, chunks.documentId),
);
const retrievalColumns = {
  id: chunks.id,
  documentId: chunks.documentId,
  workspaceId: chunks.workspaceId,
  filename: documents.filename,
  content: chunks.content,
  pageNumber: chunks.pageNumber,
  sectionHeading: chunks.sectionHeading,
  tokenCount: chunks.tokenCount,
};
function indexedScope(workspaceId: string, documentIds?: string[]) {
  return and(
    eq(chunks.workspaceId, workspaceId),
    eq(documents.status, 'indexed'),
    documentIds ? inArray(chunks.documentId, documentIds) : undefined,
  );
}

export async function listChunksForDocument(
  db: Database,
  workspaceId: string,
  documentId: string,
  page: { limit: number; cursor?: number },
) {
  const [document] = await db
    .select({ status: documents.status })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)));
  if (!document) return;
  const rows = await db
    .select({
      content: chunks.content,
      page: chunks.pageNumber,
      heading: chunks.sectionHeading,
      tokenCount: chunks.tokenCount,
      position: chunks.chunkIndex,
    })
    .from(chunks)
    .innerJoin(documents, documentJoin)
    .where(
      and(
        indexedScope(workspaceId, [documentId]),
        page.cursor === undefined ? undefined : gt(chunks.chunkIndex, page.cursor),
      ),
    )
    .orderBy(chunks.chunkIndex)
    .limit(page.limit + 1);
  return {
    chunks: rows
      .slice(0, page.limit)
      .map(({ content, page, heading, tokenCount }) => ({ content, page, heading, tokenCount })),
    nextCursor: rows.length > page.limit ? String(rows[page.limit - 1]!.position) : null,
  };
}

export function getRetrievalSnippets(db: Database, workspaceId: string, ids: string[]) {
  return db
    .select({
      id: chunks.id,
      filename: documents.filename,
      page: chunks.pageNumber,
      snippet: sql<string>`left(${chunks.content}, 400)`,
    })
    .from(chunks)
    .innerJoin(documents, documentJoin)
    .where(and(indexedScope(workspaceId), inArray(chunks.id, ids)));
}
