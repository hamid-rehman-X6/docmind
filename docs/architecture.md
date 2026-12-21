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

The client asks the API for an upload URL. The API checks membership, locks the workspace while reserving document count and bytes, and creates a `pending_upload` row with a server-generated object key. The client PUTs the file directly to MinIO or AWS S3. The signed request binds the expected content type, length, and SHA-256 checksum. It also requires `If-None-Match: *` to prevent replacement while the object exists.

The client calls `complete` after PUT succeeds. The API verifies the object's size, type, and any stored SHA-256 checksum with HEAD. It then commits `queued` and publishes to BullMQ using the document ID as the job ID. A separate database timestamp records successful dispatch. If Redis is unavailable, repeating `complete` or the in-progress `retry` resumes dispatch without changing the job ID. The worker milestone will fetch, verify the byte hash, parse, chunk, embed, and store the contents in PostgreSQL. A future consumer should re-read the workspace-scoped document and skip jobs whose rows have been deleted.

Deletion removes the object first. If storage deletion fails, the API logs the error category, returns `503`, and retains the row for retry. If the object deletion succeeds and the database commit fails, repeating DELETE reconciles the row because S3 deletion is idempotent. The database records recently deleted keys for a second cleanup pass one minute after the signed PUT expires. `pnpm cleanup:uploads` removes expired pending rows and their objects and revisits those deleted keys. It processes up to 100 of each per invocation and will become a repeatable BullMQ job later. Workspace deletion currently cascades database rows. Workspace-wide object cleanup remains a storage lifecycle task.

## Query

`retrieve → rerank → LLM → stream with citations`

The API authorizes the requested workspace, retrieves candidate chunks within that workspace, and reranks them for the question. It supplies the selected excerpts and their source metadata to the LLM, then streams the answer and citations to the web app.
