import { documentStatus } from '@docmind/db';
import { z } from 'zod';

export const uploadRequest = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.enum([
    'application/pdf',
    'text/plain',
    'text/markdown',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]),
  sizeBytes: z.int().positive(),
  sha256: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .toLowerCase(),
});

export const workspaceParams = z.object({ workspaceId: z.uuid() });
export const documentParams = workspaceParams.extend({ documentId: z.uuid() });
export const documentPagination = z.object({
  page: z.coerce.number().pipe(z.int().min(1).max(10_000)).default(1),
  limit: z.coerce.number().pipe(z.int().min(1).max(100)).default(20),
  status: z.enum(documentStatus.enumValues).optional(),
});
