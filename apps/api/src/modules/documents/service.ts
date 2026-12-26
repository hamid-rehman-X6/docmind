import type { WorkspaceAudit } from '@docmind/db';
import { randomUUID } from 'node:crypto';
import {
  deleteDocument,
  findDocumentByHash,
  getDocument,
  getDocumentWithUploader,
  listDocuments,
  markDocumentEnqueued,
  queueDocument,
  recordUploadDeletion,
  reserveDocumentUpload,
  withLockedDocument,
  type Database,
  type Document,
} from '@docmind/db';
import type { z } from 'zod';
import type { ApiConfig } from '../../config.ts';
import { AppError, BadRequest, Conflict, NotFound } from '../../errors.ts';
import { downloadTtlSeconds, uploadDeleteGraceMs, type Storage } from '../storage/s3.ts';
import type { IngestionQueue } from './queue.ts';
import type { documentPagination, uploadRequest } from './schemas.ts';

function fileBasename(filename: string) {
  return filename.split(/[\\/]/).at(-1) ?? '';
}

export function safeFilename(filename: string) {
  const sanitized = fileBasename(filename)
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  return sanitized.slice(0, 180) || 'document';
}

function documentView(document: Document & { uploadedByName: string }) {
  const {
    id,
    filename,
    mimeType,
    sizeBytes,
    status,
    errorMessage,
    pageCount,
    uploadedByName,
    attempts,
    createdAt,
    updatedAt,
  } = document;
  return {
    id,
    filename,
    mimeType,
    sizeBytes,
    status,
    errorMessage,
    pageCount,
    uploadedByName,
    attempts,
    createdAt,
    updatedAt,
  };
}

function requireDocument<T extends Document>(document: T | undefined) {
  if (!document) throw new NotFound('Document not found.');
  return document;
}

async function storageOperation<T>(operation: Promise<T>) {
  try {
    return await operation;
  } catch {
    throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Object storage is temporarily unavailable.');
  }
}

async function verifyUpload(storage: Storage, document: Document) {
  const object = await storageOperation(storage.headObject(document.s3Key));
  if (!object) throw new BadRequest('The file has not been uploaded.');
  if (object.sizeBytes !== document.sizeBytes)
    throw new BadRequest('Uploaded file size does not match.');
  if (object.mimeType !== document.mimeType)
    throw new BadRequest('Uploaded content type does not match.');
  // The ingestion worker must re-verify the bytes, including when a provider omits the stored checksum.
  if (
    object.checksum &&
    object.checksum !== Buffer.from(document.contentHash, 'hex').toString('base64')
  ) {
    throw new BadRequest('Uploaded file checksum does not match.');
  }
}

export function createDocumentService(
  db: Database,
  storage: Storage,
  queue: Pick<IngestionQueue, 'enqueueIngestion'>,
  config: ApiConfig,
) {
  function duplicate(documentId: string) {
    return new AppError(409, 'DUPLICATE_DOCUMENT', 'This file already exists in the workspace.', {
      documentId,
    });
  }

  async function requestUpload(
    workspaceId: string,
    userId: string,
    input: z.output<typeof uploadRequest>,
    record?: (id: string, filename: string) => void,
  ) {
    if (input.sizeBytes > config.UPLOAD_MAX_BYTES)
      throw new AppError(413, 'FILE_TOO_LARGE', 'The file exceeds the upload size limit.');
    const existing = await findDocumentByHash(db, workspaceId, input.sha256);
    if (existing) throw duplicate(existing.id);

    const documentId = randomUUID();
    const filename = safeFilename(input.filename);
    const key = `workspaces/${workspaceId}/documents/${documentId}/${filename}`;
    const signed = await storageOperation(
      storage.createUploadUrl(key, input.mimeType, input.sizeBytes, input.sha256),
    );
    const reservation = await reserveDocumentUpload(
      db,
      workspaceId,
      {
        id: documentId,
        filename,
        uploadedBy: userId,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        contentHash: input.sha256,
        s3Key: key,
        uploadExpiresAt: signed.expiresAt,
      },
      {
        maxDocuments: config.WORKSPACE_MAX_DOCUMENTS,
        maxStorageBytes: config.WORKSPACE_MAX_STORAGE_BYTES,
      },
    );

    switch (reservation.status) {
      case 'missing':
        throw new NotFound('Workspace not found.');
      case 'duplicate':
        throw duplicate(reservation.documentId);
      case 'document_limit':
        throw new AppError(402, 'DOCUMENT_LIMIT', 'The workspace document limit has been reached.');
      case 'storage_limit':
        throw new AppError(
          413,
          'STORAGE_QUOTA_EXCEEDED',
          'The file exceeds the remaining workspace storage quota.',
        );
      case 'reserved':
        record?.(documentId, filename);
        return { documentId, ...signed };
    }
  }

  async function dispatch(workspaceId: string, documentId: string, requestId?: string) {
    await withLockedDocument(db, workspaceId, documentId, async (tx, row) => {
      const document = requireDocument(row);
      if (document.status !== 'queued' || document.ingestionEnqueuedAt) return;
      try {
        await queue.enqueueIngestion({ workspaceId, documentId, requestId }, document.attempts > 0);
      } catch {
        throw new AppError(
          503,
          'QUEUE_UNAVAILABLE',
          'The ingestion queue is unavailable. Retry this request.',
        );
      }
      await markDocumentEnqueued(tx, workspaceId, documentId);
    });
  }

  async function complete(
    workspaceId: string,
    documentId: string,
    requestId?: string,
    record?: (document: Document) => void,
  ) {
    let completed: Document | undefined;
    const needsDispatch = await withLockedDocument(db, workspaceId, documentId, async (tx, row) => {
      const document = requireDocument(row);
      if (document.status !== 'pending_upload') {
        return (
          document.status === 'queued' &&
          document.uploadExpiresAt !== null &&
          !document.ingestionEnqueuedAt
        );
      }
      if (!document.uploadExpiresAt || document.uploadExpiresAt.getTime() <= Date.now())
        throw new BadRequest('The upload URL has expired.');
      await verifyUpload(storage, document);
      if (document.uploadExpiresAt.getTime() <= Date.now())
        throw new BadRequest('The upload URL has expired.');
      await queueDocument(tx, workspaceId, documentId, document.attempts);
      completed = document;
      return true;
    });
    // Commit the status before publishing so a consumer can immediately load the queued row.
    if (completed) record?.(completed);
    if (needsDispatch) await dispatch(workspaceId, documentId, requestId);
    return details(workspaceId, documentId);
  }

  async function retry(
    workspaceId: string,
    documentId: string,
  ): Promise<ReturnType<typeof documentView>>;
  async function retry(
    workspaceId: string,
    documentId: string,
    expectedAttempts: number,
  ): Promise<ReturnType<typeof documentView> | undefined>;
  async function retry(workspaceId: string, documentId: string, expectedAttempts?: number) {
    const eligible = await withLockedDocument(db, workspaceId, documentId, async (tx, row) => {
      if (
        expectedAttempts !== undefined &&
        (!row ||
          !(
            (row.status === 'failed' && row.attempts === expectedAttempts) ||
            (row.status === 'queued' &&
              !row.ingestionEnqueuedAt &&
              row.attempts === expectedAttempts + 1)
          ))
      )
        return false;
      const document = requireDocument(row);
      if (document.status === 'queued' && document.attempts > 0 && !document.ingestionEnqueuedAt)
        return true;
      if (document.status !== 'failed') throw new Conflict('Only failed documents can be retried.');
      await queueDocument(tx, workspaceId, documentId, document.attempts + 1);
      return true;
    });
    if (!eligible) return;
    await dispatch(workspaceId, documentId);
    return details(workspaceId, documentId);
  }

  async function details(workspaceId: string, documentId: string) {
    return documentView(
      requireDocument(await getDocumentWithUploader(db, workspaceId, documentId)),
    );
  }

  async function list(workspaceId: string, pagination: z.output<typeof documentPagination>) {
    const { page, limit, status } = pagination;
    const rows = await listDocuments(db, workspaceId, {
      limit: limit + 1,
      offset: (page - 1) * limit,
      status,
    });
    return {
      documents: rows.slice(0, limit).map(documentView),
      page,
      limit,
      hasMore: rows.length > limit,
    };
  }

  async function download(workspaceId: string, documentId: string) {
    const document = requireDocument(await getDocument(db, workspaceId, documentId));
    if (document.status === 'pending_upload')
      throw new Conflict('Confirm the upload before downloading it.');
    if (!(await storageOperation(storage.headObject(document.s3Key))))
      throw new NotFound('Document file not found.');
    return {
      downloadUrl: await storageOperation(storage.createDownloadUrl(document.s3Key)),
      expiresIn: downloadTtlSeconds,
    };
  }

  function remove(workspaceId: string, documentId: string, audit?: WorkspaceAudit) {
    return withLockedDocument(db, workspaceId, documentId, async (tx, row) => {
      const document = requireDocument(row);
      await audit?.(tx, document.filename);
      // Retain the row if S3 fails so the caller can retry. Deleting a missing object is safe.
      await storageOperation(storage.deleteObject(document.s3Key));
      if (document.uploadExpiresAt) {
        const recheckAt = new Date(document.uploadExpiresAt.getTime() + uploadDeleteGraceMs);
        if (recheckAt.getTime() > Date.now())
          await recordUploadDeletion(tx, workspaceId, documentId, document.s3Key, recheckAt);
      }
      await deleteDocument(tx, workspaceId, documentId);
    });
  }

  return { requestUpload, complete, details, list, download, retry, remove };
}
