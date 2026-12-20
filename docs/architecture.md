# DocMind architecture

The monorepo provides the web and worker entry points, local services, a database layer, and the authentication and workspace API. The ingestion and query flows below describe the planned product.

## Database

- `users` and `workspaces` have a many-to-many relationship through `memberships`. Each membership grants a workspace role. Account creation inserts the user, workspace, and owner membership in one transaction.
- A workspace owns `documents` and their `chunks`. Uploads deduplicate by workspace and SHA-256 content hash. Chunks carry the workspace ID for scoped searches and have a tenant-aware foreign key to their document. They store 1,536-dimensional embeddings and a generated English search vector, indexed with HNSW and GIN respectively.
- A workspace owns `conversations` and their `messages`. Messages have a tenant-aware foreign key to the conversation and can store chunk citations as JSON. `usage_logs` track operation costs and token counts per workspace, with optional user and conversation links. Monthly usage uses UTC calendar boundaries.
- Workspace deletion cascades to owned rows. Deleting a conversation removes its messages and clears the optional conversation link on its usage logs. The migration uses PostgreSQL's column-specific `SET NULL` to keep the workspace ID required.

The database package exports row types and Zod insert and select schemas. Query helpers take a database handle and use the workspace ID supplied by the caller after authorization. The database integration suite creates and drops a separate migrated database when `DATABASE_URL` is configured. Run `pnpm docker:up` and `pnpm test` to exercise it locally. The database role needs permission to create databases.

## Authentication and workspace access

Registration stores an Argon2id password hash and creates an owner membership with the user and workspace in one transaction. Login checks unknown emails against a dummy Argon2id hash and uses the same error for both kinds of invalid credentials. Login and registration each allow five attempts per minute per IP.

Clients send short-lived HS256 access JWTs as Bearer tokens. The JWT contains the user ID in `sub` and its expiry. The API sends an opaque refresh token in an HTTP-only, SameSite=Lax cookie scoped to `/auth` and enables Secure in production. PostgreSQL stores only the SHA-256 digest. A refresh locks the user row, creates a replacement, and revokes the prior token in one transaction. Reuse of a revoked token revokes all active refresh tokens for that user. Logout revokes the current refresh token and clears the cookie. An issued access JWT remains valid until it expires.

Workspace routes check membership and attach the authorized workspace ID and role to the request. Users outside the workspace receive 404. Database mutations recheck permissions under a workspace row lock so concurrent requests preserve the last owner. Admins can add existing users as members or admins. Email invitations remain a future improvement. See [API examples](api.md).

## Ingestion

`upload → queue → parse → chunk → embed → store`

The API authorizes the workspace, accepts an upload to S3-compatible storage, and enqueues a BullMQ job. The worker fetches the file, parses its text, splits the text into chunks, and computes embeddings. It stores the chunks, source metadata, and embeddings in PostgreSQL with pgvector, scoped to the workspace.

## Query

`retrieve → rerank → LLM → stream with citations`

The API authorizes the requested workspace, retrieves candidate chunks within that workspace, and reranks them for the question. It supplies the selected excerpts and their source metadata to the LLM, then streams the answer and citations to the web app.
