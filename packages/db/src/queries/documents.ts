import { and, asc, desc, eq, getTableColumns, lt, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../client.ts';
import {
  documents,
  uploadDeletions,
  users,
  workspaces,
  type NewDocument,
  type DocumentStatus,
} from '../schema/index.ts';
import { documentInsertSchema } from '../validation.ts';
import { inserted, positiveLimit, type Transaction } from './common.ts';

export type CreateDocumentInput = Pick<
  NewDocument,
  | 'id'
  | 'uploadedBy'
  | 'filename'
  | 'mimeType'
  | 'sizeBytes'
  | 's3Key'
  | 'contentHash'
  | 'pageCount'
  | 'uploadExpiresAt'
  | 'status'
>;

const newDocument = documentInsertSchema.pick({
  id: true,
  uploadedBy: true,
  filename: true,
  mimeType: true,
  sizeBytes: true,
  s3Key: true,
  contentHash: true,
  pageCount: true,
  uploadExpiresAt: true,
  status: true,
});

const paginationSchema = z.object({
  limit: positiveLimit,
  offset: z.int().nonnegative().default(0),
  status: z.enum(documents.status.enumValues).optional(),
});
export type Pagination = z.input<typeof paginationSchema>;

export async function createDocument(
  db: Pick<Database, 'insert'>,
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

function selectDocumentsWithUploader(db: Database) {
  return db
    .select({ ...getTableColumns(documents), uploadedByName: users.name })
    .from(documents)
    .innerJoin(users, eq(users.id, documents.uploadedBy));
}

export async function getDocumentWithUploader(
  db: Database,
  workspaceId: string,
  documentId: string,
) {
  const [document] = await selectDocumentsWithUploader(db).where(
    and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)),
  );
  return document;
}

export function listDocuments(db: Database, workspaceId: string, pagination: Pagination) {
  const { limit, offset, status } = paginationSchema.parse(pagination);
  return selectDocumentsWithUploader(db)
    .where(and(eq(documents.workspaceId, workspaceId), status && eq(documents.status, status)))
    .orderBy(desc(documents.createdAt), desc(documents.id))
    .limit(limit)
    .offset(offset);
}

export async function findDocumentByHash(
  db: Pick<Database, 'select'>,
  workspaceId: string,
  contentHash: string,
) {
  const [document] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.contentHash, contentHash)));
  return document;
}

export function listStalePendingUploads(db: Database, olderThan: Date, limit = 100) {
  // Maintenance discovers work across tenants; each subsequent mutation must lock and scope the row.
  return db
    .select({ id: documents.id, workspaceId: documents.workspaceId })
    .from(documents)
    .where(and(eq(documents.status, 'pending_upload'), lt(documents.uploadExpiresAt, olderThan)))
    .orderBy(asc(documents.uploadExpiresAt), asc(documents.id))
    .limit(positiveLimit.parse(limit));
}

export function reserveDocumentUpload(
  db: Database,
  workspaceId: string,
  input: CreateDocumentInput,
  limits: { maxDocuments: number; maxStorageBytes: number },
) {
  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('update');
    if (!workspace) return { status: 'missing' } as const;
    const duplicate = await findDocumentByHash(tx, workspaceId, input.contentHash);
    if (duplicate) return { status: 'duplicate', documentId: duplicate.id } as const;
    const [usage] = await tx
      .select({ bytes: sum(documents.sizeBytes) })
      .from(documents)
      .where(eq(documents.workspaceId, workspaceId));
    const count = await tx.$count(documents, eq(documents.workspaceId, workspaceId));
    if (count >= limits.maxDocuments) return { status: 'document_limit' } as const;
    if (BigInt(usage?.bytes ?? 0) + BigInt(input.sizeBytes) > BigInt(limits.maxStorageBytes))
      return { status: 'storage_limit' } as const;
    const document = await createDocument(tx, workspaceId, { ...input, status: 'pending_upload' });
    return { status: 'reserved', document } as const;
  });
}

export function withLockedDocument<T>(
  db: Database,
  workspaceId: string,
  documentId: string,
  run: (tx: Transaction, document: typeof documents.$inferSelect | undefined) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    const [document] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
      .for('update');
    return run(tx, document);
  });
}

export function queueDocument(
  tx: Transaction,
  workspaceId: string,
  documentId: string,
  attempts: number,
) {
  return tx
    .update(documents)
    .set({
      status: 'queued',
      errorMessage: null,
      attempts,
      ingestionEnqueuedAt: null,
      processingStartedAt: null,
      indexedAt: null,
    })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)));
}

export function markDocumentEnqueued(tx: Transaction, workspaceId: string, documentId: string) {
  return tx
    .update(documents)
    .set({ ingestionEnqueuedAt: new Date() })
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)));
}

export function deleteDocument(tx: Transaction, workspaceId: string, documentId: string) {
  return tx
    .delete(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)));
}

export function recordUploadDeletion(
  tx: Transaction,
  workspaceId: string,
  documentId: string,
  s3Key: string,
  eligibleAt: Date,
) {
  return tx
    .insert(uploadDeletions)
    .values({ workspaceId, documentId, s3Key, eligibleAt })
    .onConflictDoNothing();
}

export function listUploadDeletions(db: Database, cutoff: Date, limit = 100) {
  return db
    .select()
    .from(uploadDeletions)
    .where(lt(uploadDeletions.eligibleAt, cutoff))
    .orderBy(asc(uploadDeletions.eligibleAt), asc(uploadDeletions.documentId))
    .limit(positiveLimit.parse(limit));
}

export function clearUploadDeletion(db: Database, workspaceId: string, documentId: string) {
  return db
    .delete(uploadDeletions)
    .where(
      and(eq(uploadDeletions.workspaceId, workspaceId), eq(uploadDeletions.documentId, documentId)),
    );
}

export async function updateDocumentStatus(
  db: Pick<Database, 'update'>,
  workspaceId: string,
  documentId: string,
  status: DocumentStatus,
  errorMessage?: string | null,
  progress?: { attempt: number; pageCount?: number; embeddingModel?: string; indexedAt?: Date },
) {
  const [document] = await db
    .update(documents)
    .set({
      status,
      errorMessage: errorMessage ?? null,
      pageCount: progress?.pageCount,
      embeddingModel: progress?.embeddingModel,
      indexedAt: progress?.indexedAt,
    })
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.id, documentId),
        progress && eq(documents.attempts, progress.attempt),
      ),
    )
    .returning();
  return document;
}
