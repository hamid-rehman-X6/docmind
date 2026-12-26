# DocMind architecture

The monorepo provides the web app, workspace API, ingestion worker, and streamed document chat.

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

The client calls `complete` after PUT succeeds. The API verifies the object's size, type, and any stored SHA-256 checksum with HEAD. It then commits `queued` and publishes `{ documentId, workspaceId }` to BullMQ using the document ID as the job ID. A separate database timestamp records successful dispatch. If Redis is unavailable, repeating `complete` or the in-progress `retry` resumes dispatch without changing the job ID.

The worker reloads the document using both IDs, increments the attempt counter, and downloads the object with a byte limit. It verifies the SHA-256 hash before handing the bytes to the parser. PDF extraction preserves real page numbers. DOCX, plain text, and Markdown each use a single logical page. OCR is future work. Extracted text is normalized and chunked with `cl100k_base`, targeting 600 tokens and 100 tokens of overlap within a page. The hard ceiling is 800 tokens per chunk.

`pending_upload → queued → parsing → chunking → embedding → indexed`

- While `parsing`, the worker extracts text within the page, character, memory, and time limits. It records the page count when moving to `chunking`.
- Before `embedding`, the worker checks the estimated token count against the workspace's monthly quota. It updates BullMQ progress after each embedding batch. BullMQ renews the processing lock while the worker runs.
- A PostgreSQL transaction rechecks actual token usage under a workspace lock, replaces the chunks, marks the document `indexed`, and records usage. An attempt guard prevents an older delivery from committing over a newer one. Missing and already indexed documents are acknowledged without work. Concurrent embedding requests can incur provider charges before a commit discovers that quota has been consumed.
- Permanent failures such as an invalid file, a hash mismatch, a limit violation, or an invalid embedding mark the document `failed` immediately. The worker tells BullMQ to stop retrying and stores a safe error message. Transient failures retain their stage between attempts and get the queue's exponential backoff. The last attempt sets `failed` with a generic message. The workspace retry endpoint can move a failed document back to `queued`.

The environment template selects OpenAI embeddings. Isolated tests use deterministic fake embeddings. Run `pnpm worker:start` with the API and Docker services running, or use `pnpm dev` to start all apps. Use `pnpm queue:failed` to inspect up to 100 failed jobs and `pnpm queue:failed -- --retry <jobId>` to requeue one. To use OpenAI for new ingestion, set `EMBEDDING_PROVIDER=openai` and `OPENAI_API_KEY` in the local `.env`, then restart the worker. The OpenAI provider sends chunk text to OpenAI and uses `text-embedding-3-small`. Existing stored embeddings stay with their original provider.

The `.env.example` file lists all runtime limits. Defaults are 25 MiB per file, 500 pages, 1 million extracted characters, a 30-second parse deadline, 1,000 chunks per document, 64 inputs per embedding batch, two concurrent jobs, and a 60-second graceful shutdown deadline.

Deletion removes the object first. If storage deletion fails, the API logs the error category, returns `503`, and retains the row for retry. If the object deletion succeeds and the database commit fails, repeating DELETE reconciles the row because S3 deletion is idempotent. The database records recently deleted keys for a second cleanup pass one minute after the signed PUT expires. `pnpm cleanup:uploads` removes expired pending rows and their objects and revisits those deleted keys. It processes up to 100 of each per invocation and will become a repeatable BullMQ job later. Workspace deletion currently cascades database rows. Workspace-wide object cleanup remains a storage lifecycle task.

## Query

Conversations are private to their creators. PostgreSQL admits a stream under the workspace row lock after checking the current monthly quota and the number of active streams. The per-user request limit uses Fastify's store in each API process.

```mermaid
sequenceDiagram
    participant Web
    participant API
    participant DB as PostgreSQL
    participant RAG
    participant Provider
    Web->>API: Submit question
    API->>DB: Check admission and persist messages
    API-->>Web: SSE start with assistant ID
    API->>RAG: Run answer generator
    RAG->>DB: Load bounded history
    opt Rewrite enabled and history exists
        RAG->>Provider: Rewrite query
    end
    RAG->>Provider: Embed query
    par Vector search
        RAG->>DB: Rank scoped indexed chunks by cosine similarity
    and Keyword search
        RAG->>DB: Rank scoped indexed keyword matches
    end
    RAG->>RAG: Fuse ranks with RRF
    opt Reranking selected
        RAG->>Provider: Score the shortlist with a bounded timeout
    end
    RAG->>RAG: Gate relevance and pack sources
    opt Relevant sources found
        RAG->>Provider: Generate from escaped source excerpts
        Provider-->>RAG: Answer deltas and usage
    end
    RAG-->>API: Stream deltas
    API-->>Web: Token frames
    API->>DB: Persist terminal state and usage
    API-->>Web: Citations and done, or error
```

The hybrid search scores workspace-scoped indexed chunks with English PostgreSQL full-text ranking and exact cosine similarity. Both searches honor the optional document filter. New ingestion records its embedding model. The migration fills the model for older indexed documents where the workspace has a single recorded ingestion model. Documents with unknown model history remain searchable by keyword. Reindex those documents with the current model to include them in vector retrieval.

The defaults are 20 vector and 20 keyword candidates, k=60 for reciprocal rank fusion, 6 context chunks, and 4,400 context tokens. A keyword match or cosine similarity of 0.35 admits the candidates. Rewrite uses up to 12 recent completed messages within 1,600 tokens and falls back to the original question on failure. Generation defaults to 800 output tokens. The model receives escaped source blocks and no tools. Citation parsing removes invalid markers from the persisted answer and preserves code. [.env.example](../.env.example)

Chat allows 20 requests per user per minute and two active streams per workspace by default. The quota check uses recorded usage at admission. In-flight calls can finish above the quota, and later calls are rejected until the UTC monthly reset. The API records query embedding, rewrite, rerank, and answer usage separately. It estimates partial token counts when a canceled stream lacks provider usage. OpenAI transient failures retry only before the first delta. [OpenAI Chat API](https://developers.openai.com/api/reference/resources/chat)

A disconnected client aborts the provider and leaves a stopped partial answer. A provider failure leaves an error state and logs a reason code. The default deadline is 90 seconds. Admission can recover stale streaming rows after ten minutes if an API process exits unexpectedly. Debug scores and timings require server opt-in and an explicit request by the admin or owner who created the conversation. [Chat API](api.md#chat)

Reranking defaults to `none`. The fake scorer ranks by lexical overlap, the LLM scores numbered untrusted blocks with strict JSON, and Cohere is optional. The default shortlist has 30 candidates. Each candidate has a 320-token limit, and reranking has a 3.5-second deadline. A timeout, invalid result, or provider failure preserves fused order and records a warning and trace flag. An optional score threshold on the 0-10 scale replaces the legacy gate only after valid reranking. [Cohere Rerank API](https://docs.cohere.com/reference/rerank)

## Workspace administration

The queue is shared in Redis. Administrative counts, durations and pages come from workspace documents. Redis enriches failed rows after both application IDs match. Ingestion records the first processing timestamp of the current run and its successful indexed timestamp. Manual retry resets both. Reports distinguish queue wait from elapsed processing and omit historical durations without recorded endpoints. Bulk retries bind each document to its expected attempt count so repeating a request cannot retry a later failure.

The inspector uses stored rankings and fresh, bounded excerpts from the same workspace. Creators with admin or owner roles can inspect their own answers. Usage zero-fills UTC chart dates, reports cost by operation and model, and projects month-end tokens from UTC pace with a one-day minimum. Admin views add per-user totals and a streamed CSV that neutralizes spreadsheet formulas.

## Frontend

The Next App Router serves the public site and the protected workspace shell. When Login or Register receives a refresh cookie, the Next proxy checks the session with the API before redirecting to the workspace. An invalid session clears the stale cookie and leaves the form accessible. The check does not rotate the refresh token. Protected routes use cookie presence as a navigation hint. The API remains authoritative for every permission check. A narrow auth route handler adapts the cookie path for same-site refresh and page navigation. The typed fetch client coalesces refresh calls and retries unauthorized requests once. TanStack Query keys include workspace paths. Digital document transfers use Web Crypto or an incremental SHA-256 implementation, direct signed PUTs with XMLHttpRequest progress, and conditional status polling.

Workspace screens use the real API. Chat passes SSE through the Next.js API rewrite. The public landing preview is an illustrative product example. UI research, tokens and dependencies are recorded in [ui-plan.md](ui-plan.md).

## Activity event delivery

```mermaid
flowchart LR
  API[Workspace services] --> Emit[Typed activity catalog and redaction]
  Worker[Ingestion worker] --> Emit
  Emit --> Buffer[Bounded process-local buffer]
  Buffer --> DB[(Workspace activity events)]
  Emit --> Transaction[Audited mutation transaction]
  Transaction --> DB
  DB --> View[Scoped activity API]
  View --> UI[Timeline, exports and status]
  API --> Pino[Technical stdout logs]
  Worker --> Pino
```

Request IDs connect HTTP errors, pino records and activity entries. Document operations use the document ID as the ingestion correlation and job ID. Worker retries use the document ID, persisted attempt and action as the deduplication key. Audited changes persist their events in the same database transaction. Operational writes flush in bounded batches and at graceful shutdown. Each API query applies tenant scope and the caller's visibility. See [Activity log](activity-log.md).
