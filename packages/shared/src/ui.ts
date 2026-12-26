import { z } from 'zod';
export const id = z.uuid(),
  name = z.string().trim().min(1).max(120),
  role = z.enum(['owner', 'admin', 'member']);
export const login = z.object({ email: z.email(), password: z.string().min(1).max(1024) });
export const register = login.extend({
  name,
  workspaceName: name,
  password: z.string().min(10).max(1024),
});
export const user = z.object({ id, name, email: z.email() });
export const workspace = z.object({
  id,
  name,
  slug: z.string(),
  plan: z.string(),
  monthlyTokenQuota: z.number(),
  role,
});
export const me = z.object({ user, workspaces: z.array(workspace) });
export const member = z.object({ userId: id, name, email: z.email(), role });
export const statuses = [
  'pending_upload',
  'queued',
  'parsing',
  'chunking',
  'embedding',
  'indexed',
  'failed',
] as const;
export const documentSchema = z.object({
  id,
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  status: z.enum(statuses),
  pageCount: z.number().nullable(),
  uploadedByName: z.string(),
  errorMessage: z.string().nullable(),
  attempts: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const documents = z.object({
  documents: z.array(documentSchema),
  page: z.number(),
  limit: z.number(),
  hasMore: z.boolean(),
});
export const upload = z.object({
  documentId: id,
  uploadUrl: z.url(),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.string(),
});
export const citation = z.object({
  index: z.int().positive(),
  chunkId: id,
  documentId: id,
  filename: z.string(),
  page: z.number().nullable(),
  snippet: z.string(),
});
export const message = z.object({
  id,
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  citations: citation.array(),
  status: z.enum(['streaming', 'complete', 'stopped', 'error']).default('complete'),
});
export const conversation = z.object({ id, title: name });
export const conversationPage = z.object({
  conversations: conversation.array(),
  nextCursor: z.string().nullable(),
});
export const conversationDetail = conversation.extend({
  messages: message.array(),
  nextCursor: z.string().nullable(),
});
export const prompt = z.strictObject({
  content: z
    .string()
    .trim()
    .min(1)
    .max(8000)
    .refine((v) => !v.includes('\0')),
  documentIds: id.array().min(1).max(20).optional(),
});
export const streamEvent = z.discriminatedUnion('event', [
  z.object({ event: z.literal('start'), data: z.object({ messageId: id }) }),
  z.object({ event: z.literal('token'), data: z.object({ text: z.string() }) }),
  z.object({ event: z.literal('citations'), data: citation.array() }),
  z.object({
    event: z.literal('done'),
    data: z.object({ messageId: id, tokensIn: z.number(), tokensOut: z.number() }),
  }),
  z.object({
    event: z.literal('error'),
    data: z.object({ code: z.string(), message: z.string(), requestId: z.string().optional() }),
  }),
]);
export const usage = z.object({
  tokens: z.number(),
  cost: z.number(),
  chunks: z.number(),
  daily: z.array(z.object({ date: z.string(), tokens: z.number() })),
  operations: z.record(z.string(), z.number()),
  models: z.record(z.string(), z.number()),
  quota: z.object({ used: z.number(), quota: z.number(), resetsAt: z.iso.datetime() }),
  quotaStatus: z.enum(['normal', 'warning', 'exceeded']),
  projectedMonthTokens: z.number(),
  operationCosts: z.record(z.string(), z.number()),
  modelCosts: z.record(z.string(), z.number()),
  topUsers: z
    .array(z.object({ userId: id, name: z.string(), tokens: z.number(), cost: z.number() }))
    .optional(),
  groups: z.array(z.object({ key: z.string(), tokens: z.number(), cost: z.number() })).optional(),
});
export const chunkPage = z.object({
  chunks: z.array(
    z.object({
      content: z.string(),
      page: z.number().nullable(),
      heading: z.string().nullable(),
      tokenCount: z.int().nonnegative(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export const queueStats = z.object({
  counts: z.record(z.enum(statuses), z.int().nonnegative()),
  averageMs: z.number().nullable(),
  p95Ms: z.number().nullable(),
  oldestQueuedMs: z.number().nullable(),
  failureRate: z.number().nullable(),
  sampleSize: z.number(),
});
export const queuePage = z.object({
  items: z.array(
    z.object({
      id,
      filename: z.string(),
      status: z.enum(statuses),
      attempts: z.int(),
      errorMessage: z.string().nullable(),
      failureCategory: z.string().nullable(),
      failedAt: z.iso.datetime().nullable(),
      queuedAt: z.iso.datetime().nullable(),
      processingStartedAt: z.iso.datetime().nullable(),
      indexedAt: z.iso.datetime().nullable(),
    }),
  ),
  page: z.int(),
  hasMore: z.boolean(),
});
export const bulkRetryResult = z.object({
  retried: z.int(),
  skipped: z.int(),
  unavailable: z.int(),
});
const traceCandidate = z.object({
  chunkId: id,
  score: z.number(),
  similarity: z.number().optional(),
  rank: z.number().optional(),
  fusedPosition: z.int().optional(),
  rerankPosition: z.int().optional(),
  rerankScore: z.number().optional(),
  finalPosition: z.int().optional(),
});
export const retrievalTrace = z.object({
  timings: z.record(z.string(), z.number()),
  candidates: traceCandidate.array(),
  rewrittenQuery: z.string().optional(),
  reranker: z.string().optional(),
  chatModel: z.string().optional(),
  embeddingModel: z.string().optional(),
  rerank_failed: z.boolean().optional(),
  gate: z
    .enum([
      'legacy-accepted',
      'legacy-rejected',
      'rerank-accepted',
      'rerank-rejected',
      'empty-context',
    ])
    .optional(),
});
export const retrievalDetails = retrievalTrace.extend({
  tokensIn: z.int().nullable(),
  tokensOut: z.int().nullable(),
  candidates: traceCandidate
    .extend({
      filename: z.string().nullable(),
      page: z.int().nullable(),
      snippet: z.string().nullable(),
    })
    .array(),
});
export type Workspace = z.infer<typeof workspace>;
export type Doc = z.infer<typeof documentSchema>;
export type Citation = z.infer<typeof citation>;
export type Message = z.infer<typeof message>;
export type StreamEvent = z.infer<typeof streamEvent>;
