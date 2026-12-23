import { GetObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { PermanentIngestionError, TransientIngestionError } from '@docmind/rag';
import type { StorageConfig } from '@docmind/shared';

export function createDownloadStorage(config: StorageConfig) {
  const client = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_ENDPOINT,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials:
      config.S3_ACCESS_KEY && config.S3_SECRET_KEY
        ? { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY }
        : undefined,
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 3000,
      requestTimeout: 60_000,
      throwOnRequestTimeout: true,
    },
  });

  async function download(key: string, maxBytes: number, signal?: AbortSignal) {
    try {
      const timeout = AbortSignal.timeout(60_000);
      const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await client.send(
        new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: key }),
        { abortSignal },
      );
      if (!response.Body) throw new TransientIngestionError('storage');
      const reader = response.Body.transformToWebStream().getReader();
      const cancel = () => {
        void reader.cancel().catch(() => {});
      };
      abortSignal.addEventListener('abort', cancel, { once: true });
      try {
        abortSignal.throwIfAborted();
        if (response.ContentLength !== undefined && response.ContentLength > maxBytes)
          throw new PermanentIngestionError('size');
        const parts: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const chunk = await reader.read();
          abortSignal.throwIfAborted();
          if (chunk.done) break;
          total += chunk.value.byteLength;
          if (total > maxBytes) throw new PermanentIngestionError('size');
          parts.push(chunk.value);
        }
        return Buffer.concat(parts, total);
      } finally {
        abortSignal.removeEventListener('abort', cancel);
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof PermanentIngestionError) throw error;
      throw new TransientIngestionError(
        'storage',
        error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined,
      );
    }
  }
  return { download, close: () => client.destroy() };
}
