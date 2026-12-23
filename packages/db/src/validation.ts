import { createInsertSchema, createSelectSchema } from 'drizzle-zod';
import { z } from 'zod';
import {
  chunks,
  conversations,
  documents,
  embeddingDimensions,
  memberships,
  messages,
  refreshTokens,
  usageLogs,
  users,
  workspaces,
  type Citation,
} from './schema/index.ts';

const lowercaseEmail = z
  .email()
  .refine((email) => email === email.toLowerCase(), 'Use lowercase email.');
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const embeddingSchema = z
  .array(z.number())
  .length(embeddingDimensions)
  .refine(
    (embedding) => embedding.some((value) => value !== 0),
    'Cosine search requires a nonzero vector.',
  );

export const citationSchema = z.object({
  index: z.int().positive().optional(),
  filename: z.string().optional(),
  chunkId: z.uuid(),
  documentId: z.uuid(),
  page: z.int().positive().nullable(),
  snippet: z.string(),
}) satisfies z.ZodType<Citation>;

export const userInsertSchema = createInsertSchema(users, { email: lowercaseEmail });
export const userSelectSchema = createSelectSchema(users, { email: lowercaseEmail });
export const workspaceInsertSchema = createInsertSchema(workspaces);
export const workspaceSelectSchema = createSelectSchema(workspaces);
export const membershipInsertSchema = createInsertSchema(memberships);
export const membershipSelectSchema = createSelectSchema(memberships);
export const documentInsertSchema = createInsertSchema(documents, { contentHash: sha256 });
export const documentSelectSchema = createSelectSchema(documents, { contentHash: sha256 });
export const chunkInsertSchema = createInsertSchema(chunks, { embedding: embeddingSchema });
export const chunkSelectSchema = createSelectSchema(chunks, {
  embedding: embeddingSchema,
  searchVector: z.string(),
});
export const conversationInsertSchema = createInsertSchema(conversations);
export const conversationSelectSchema = createSelectSchema(conversations);
export const messageInsertSchema = createInsertSchema(messages, {
  citations: z.array(citationSchema).optional(),
});
export const messageSelectSchema = createSelectSchema(messages, {
  citations: z.array(citationSchema),
});
export const usageLogInsertSchema = createInsertSchema(usageLogs);
export const usageLogSelectSchema = createSelectSchema(usageLogs);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const refreshTokenInsertSchema = createInsertSchema(refreshTokens, { tokenHash: digest });
export const refreshTokenSelectSchema = createSelectSchema(refreshTokens, { tokenHash: digest });
