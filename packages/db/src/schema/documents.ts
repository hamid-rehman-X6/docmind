import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
  varchar,
  vector,
} from 'drizzle-orm/pg-core';
import { users, workspaces } from './accounts.ts';
import { timestamps } from './columns.ts';

export const embeddingDimensions = 1536;
export const documentStatus = pgEnum('document_status', [
  'queued',
  'parsing',
  'chunking',
  'embedding',
  'indexed',
  'failed',
]);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    s3Key: text('s3_key').notNull(),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    status: documentStatus('status').default('queued').notNull(),
    errorMessage: text('error_message'),
    pageCount: integer('page_count'),
    attempts: integer('attempts').default(0).notNull(),
    ...timestamps(),
  },
  (table) => [
    unique('documents_workspace_content_hash_key').on(table.workspaceId, table.contentHash),
    unique('documents_workspace_id_key').on(table.workspaceId, table.id),
    check('documents_content_hash_sha256', sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`),
    index('documents_workspace_status_idx').on(table.workspaceId, table.status),
    index('documents_workspace_created_at_idx').on(table.workspaceId, table.createdAt.desc()),
  ],
);

// Drizzle supports generated columns and HNSW indexes. tsvector needs a custom type.
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    pageNumber: integer('page_number'),
    sectionHeading: text('section_heading'),
    tokenCount: integer('token_count').notNull(),
    embedding: vector('embedding', { dimensions: embeddingDimensions }).notNull(),
    searchVector: tsvector('search_vector')
      .notNull()
      .generatedAlwaysAs(
        (): ReturnType<typeof sql> => sql`to_tsvector('english', ${chunks.content})`,
      ),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'chunks_workspace_document_fk',
      columns: [table.workspaceId, table.documentId],
      foreignColumns: [documents.workspaceId, documents.id],
    }).onDelete('cascade'),
    unique('chunks_document_index_key').on(table.documentId, table.chunkIndex),
    index('chunks_embedding_hnsw_idx').using('hnsw', table.embedding.op('vector_cosine_ops')),
    index('chunks_search_vector_gin_idx').using('gin', table.searchVector),
    index('chunks_workspace_document_idx').on(table.workspaceId, table.documentId),
  ],
);

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type DocumentStatus = Document['status'];
export type Chunk = typeof chunks.$inferSelect;
export type NewChunk = typeof chunks.$inferInsert;
