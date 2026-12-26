import { z } from 'zod';
import { name, id, role } from './ui.ts';
export const workspaceNameRequest = z.strictObject({ name });
export const deleteWorkspaceRequest = z.strictObject({ confirmName: name });
export const addMemberRequest = z.strictObject({ email: z.email(), role });
export const changeRoleRequest = z.strictObject({ role });
export const titleRequest = z.strictObject({ title: name });
export const pageQuery = z.object({
  cursor: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const conversationQuery = pageQuery.extend({ q: z.string().trim().max(120).optional() });
export const queuePageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export const bulkRetryRequest = z.strictObject({
  confirm: z.literal(true),
  documents: z
    .array(z.object({ id, attempts: z.int().nonnegative() }))
    .min(1)
    .max(50)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
});
export const usageRange = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  groupBy: z.enum(['day', 'operation', 'model']).optional(),
  days: z.enum(['7', '30']).default('30'),
});
export const documentUploadRequest = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.enum([
    'application/pdf',
    'text/plain',
    'text/markdown',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]),
  sizeBytes: z.int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const apiFailure = z.object({
  error: z.object({
    requestId: z.string().optional(),
    code: z.string(),
    message: z.string(),
    documentId: id.optional(),
    resetsAt: z.iso.datetime().optional(),
  }),
});
export const downloadTicket = z.object({ downloadUrl: z.url(), expiresIn: z.number().positive() });
export const loginResponse = z.object({ accessToken: z.string().min(1) });
