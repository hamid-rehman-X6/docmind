import {
  clearUploadDeletion,
  createDatabase,
  deleteDocument,
  insertActivityEvent,
  listStalePendingUploads,
  listUploadDeletions,
  recordUploadDeletion,
  withLockedDocument,
  type Database,
} from '@docmind/db';
import { buildActivityEvent } from '@docmind/shared';
import { readDatabaseUrl, readStorageConfig } from '../../config.ts';
import { createStorage, uploadDeleteGraceMs, type Storage } from '../storage/s3.ts';

export async function cleanupStaleUploads(
  db: Database,
  storage: Pick<Storage, 'deleteObject'>,
  cutoff = new Date(),
) {
  let removed = 0;
  let failed = 0;
  const candidates = await listStalePendingUploads(db, cutoff);
  for (const { workspaceId, id } of candidates) {
    try {
      const deleted = await withLockedDocument(db, workspaceId, id, async (tx, document) => {
        if (
          document?.status !== 'pending_upload' ||
          !document.uploadExpiresAt ||
          document.uploadExpiresAt >= cutoff
        )
          return false;
        await storage.deleteObject(document.s3Key);
        const recheckAt = new Date(document.uploadExpiresAt.getTime() + uploadDeleteGraceMs);
        if (recheckAt > cutoff)
          await recordUploadDeletion(tx, workspaceId, id, document.s3Key, recheckAt);
        await deleteDocument(tx, workspaceId, id);
        return document;
      });
      if (deleted) {
        removed++;
        const event = buildActivityEvent('document.upload.expired_cleaned', {
          workspaceId,
          actorType: 'system',
          targetType: 'document',
          targetId: id,
          targetLabel: deleted.filename,
          correlationId: id,
          dedupeKey: id + ':expired',
          details: {},
        });
        if (event) await insertActivityEvent(db, workspaceId, event).catch(() => undefined);
      }
    } catch {
      failed++;
    }
  }

  let rechecked = 0;
  for (const row of await listUploadDeletions(db, cutoff)) {
    try {
      await storage.deleteObject(row.s3Key);
      await clearUploadDeletion(db, row.workspaceId, row.documentId);
      rechecked++;
    } catch {
      failed++;
    }
  }

  return { removed, rechecked, failed };
}

export async function runCleanup() {
  const databaseUrl = readDatabaseUrl();
  const storage = createStorage(readStorageConfig());
  const { db, close } = createDatabase(databaseUrl);
  try {
    return await cleanupStaleUploads(db, storage);
  } finally {
    storage.close();
    await close();
  }
}
