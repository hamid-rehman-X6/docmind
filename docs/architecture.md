# DocMind architecture

The monorepo provides the web, API, and worker entry points, local services, and the database layer. The ingestion and query flows below describe the planned product.

## Database

- `users` and `workspaces` have a many-to-many relationship through `memberships`. Each membership grants a workspace role. Account creation inserts the user, workspace, and owner membership in one transaction.
- A workspace owns `documents` and their `chunks`. Uploads deduplicate by workspace and SHA-256 content hash. Chunks carry the workspace ID for scoped searches and have a tenant-aware foreign key to their document. They store 1,536-dimensional embeddings and a generated English search vector, indexed with HNSW and GIN respectively.
- A workspace owns `conversations` and their `messages`. Messages have a tenant-aware foreign key to the conversation and can store chunk citations as JSON. `usage_logs` track operation costs and token counts per workspace, with optional user and conversation links. Monthly usage uses UTC calendar boundaries.
- Workspace deletion cascades to owned rows. Deleting a conversation removes its messages and clears the optional conversation link on its usage logs. The migration uses PostgreSQL's column-specific `SET NULL` to keep the workspace ID required.

The database package exports row types and Zod insert and select schemas. Query helpers take a database handle and use the workspace ID supplied by the caller after authorization. The database integration suite creates and drops a separate migrated database when `DATABASE_URL` is configured. Run `pnpm docker:up` and `pnpm test` to exercise it locally. The database role needs permission to create databases.

## Ingestion

`upload → queue → parse → chunk → embed → store`

The API authorizes the workspace, accepts an upload to S3-compatible storage, and enqueues a BullMQ job. The worker fetches the file, parses its text, splits the text into chunks, and computes embeddings. It stores the chunks, source metadata, and embeddings in PostgreSQL with pgvector, scoped to the workspace.

## Query

`retrieve → rerank → LLM → stream with citations`

The API authorizes the requested workspace, retrieves candidate chunks within that workspace, and reranks them for the question. It supplies the selected excerpts and their source metadata to the LLM, then streams the answer and citations to the web app.
