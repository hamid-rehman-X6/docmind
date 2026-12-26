import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  type BucketLocationConstraint,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageConfig } from '../../config.ts';

export const uploadTtlSeconds = 600;
export const downloadTtlSeconds = 300;
export const uploadDeleteGraceMs = 60_000;

function isMissing(error: unknown) {
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
}

export function createStorage(config: StorageConfig) {
  const client = new S3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials:
      config.S3_ACCESS_KEY && config.S3_SECRET_KEY
        ? { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY }
        : undefined,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 7000, throwOnRequestTimeout: true },
  });
  const Bucket = config.S3_BUCKET;

  async function ensureBucket() {
    try {
      await client.send(new HeadBucketCommand({ Bucket }));
      return;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    const region = config.S3_REGION;
    try {
      await client.send(
        new CreateBucketCommand({
          Bucket,
          CreateBucketConfiguration:
            region === 'us-east-1'
              ? undefined
              : { LocationConstraint: region as BucketLocationConstraint },
        }),
      );
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.name !== 'BucketAlreadyOwnedByYou')
        throw error;
    }
  }

  async function createUploadUrl(key: string, mimeType: string, sizeBytes: number, sha256: string) {
    const checksum = Buffer.from(sha256, 'hex').toString('base64');
    const signingDate = new Date(Math.floor(Date.now() / 1000) * 1000);
    const headers = {
      'content-type': mimeType,
      'content-length': String(sizeBytes),
      'if-none-match': '*',
      'x-amz-checksum-sha256': checksum,
    };
    const uploadUrl = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket,
        Key: key,
        ContentType: mimeType,
        ContentLength: sizeBytes,
        IfNoneMatch: '*',
        ChecksumSHA256: checksum,
      }),
      {
        signingDate,
        expiresIn: uploadTtlSeconds,
        signableHeaders: new Set(Object.keys(headers)),
        unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
      },
    );
    return {
      uploadUrl,
      headers,
      expiresAt: new Date(signingDate.getTime() + uploadTtlSeconds * 1000),
    };
  }

  async function headObject(key: string) {
    try {
      const object = await client.send(
        new HeadObjectCommand({ Bucket, Key: key, ChecksumMode: 'ENABLED' }),
      );
      return {
        sizeBytes: object.ContentLength,
        mimeType: object.ContentType,
        checksum: object.ChecksumSHA256,
      };
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  function createDownloadUrl(key: string) {
    return getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket,
        Key: key,
        ResponseContentDisposition: 'attachment',
        ResponseCacheControl: 'private, no-store',
      }),
      { expiresIn: downloadTtlSeconds },
    );
  }

  async function deleteObject(key: string) {
    await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
  }

  return {
    ensureBucket,
    async checkBucket() {
      await client.send(new HeadBucketCommand({ Bucket }), {
        abortSignal: AbortSignal.timeout(1800),
      });
    },
    createUploadUrl,
    headObject,
    createDownloadUrl,
    deleteObject,
    close: () => client.destroy(),
  };
}

export type Storage = ReturnType<typeof createStorage>;
