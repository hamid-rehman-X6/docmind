import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../client.ts';
import { documents, type NewDocument, type DocumentStatus } from '../schema/index.ts';
import { documentInsertSchema } from '../validation.ts';
import { inserted, positiveLimit } from './common.ts';

export type CreateDocumentInput = Pick<
  NewDocument,
  'uploadedBy' | 'filename' | 'mimeType' | 'sizeBytes' | 's3Key' | 'contentHash' | 'pageCount'
>;

const newDocument = documentInsertSchema.pick({
  uploadedBy: true,
  filename: true,
  mimeType: true,
  sizeBytes: true,
  s3Key: true,
  contentHash: true,
  pageCount: true,
});

const paginationSchema = z.object({
  limit: positiveLimit,
  offset: z.int().nonnegative().default(0),
});
export type Pagination = z.input<typeof paginationSchema>;

export async function createDocument(
  db: Database,
  workspaceId: string,
  input: CreateDocumentInput,
) {
  const [document] = await db
    .insert(documents)
    .values({ ...newDocument.parse(input), workspaceId })
    .returning();
  return inserted(document);
}

export async function getDocument(db: Database, workspaceId: string, documentId: string) {
  const [document] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)));
  return document;
}

export function listDocuments(db: Database, workspaceId: string, pagination: Pagination) {
  const { limit, offset } = paginationSchema.parse(pagination);
  return db
    .select()
    .from(documents)
    .where(eq(documents.workspaceId, workspaceId))
    .orderBy(desc(documents.createdAt), desc(documents.id))
    .limit(limit)
    .offset(offset);
}

export async function updateDocumentStatus(
  db: Database,
  workspaceId: string,
  documentId: string,
  status: DocumentStatus,
  errorMessage?: string | null,
) {
  const [document] = await db
    .update(documents)
    .set({ status, errorMessage: errorMessage ?? null })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .returning();
  return document;
}
