# DocMind

DocMind is a multi-tenant retrieval-augmented generation (RAG) SaaS. Users create workspaces, upload documents for asynchronous indexing, and chat with their documents through streamed answers with citations.

## Stack

TypeScript and pnpm workspaces power the monorepo. The web app uses Next.js App Router and Tailwind CSS. The API uses Fastify and the worker uses BullMQ with Redis. Drizzle ORM manages PostgreSQL with pgvector. Shared schemas use Zod. Docker Compose runs PostgreSQL and Redis for local development and provides an optional MinIO profile for isolated tests. Vitest and ESLint provide test and lint tooling.

## Folder responsibilities

| Path              | Responsibility                                       |
| ----------------- | ---------------------------------------------------- |
| `apps/web`        | Browser UI and Next.js routes                        |
| `apps/api`        | HTTP endpoints and request validation                |
| `apps/worker`     | BullMQ jobs and asynchronous processing              |
| `packages/db`     | Database client, schema, and migrations              |
| `packages/shared` | Zod schemas and shared types                         |
| `packages/rag`    | Chunking, embedding, and retrieval                   |
| `packages/config` | Shared TypeScript and ESLint configuration           |
| `evals`           | Evaluation datasets and harness                      |
| `infra`           | Supporting local infrastructure and container builds |
| `scripts`         | Repository maintenance and development scripts       |
| `docs`            | Architecture and milestone documentation             |

## Required checks

Run all three commands from the repository root before finishing a task.

```sh
pnpm lint
pnpm typecheck
pnpm test
```

## Coding conventions and rules

- Keep changes small and scoped to the task.
- Use strict TypeScript, avoid `any`, and validate API boundary data with Zod.
- Keep functions small and prefer named exports. Use default exports where the framework requires them.
- Never commit secrets. Keep local credentials in the ignored `.env` file.
- Always filter tenant-owned queries by `workspace_id` using the authorized workspace ID. Apply the workspace scope to reads, writes, deletes, and retrieval.
- For workspace routes, run `authenticate` and `requireWorkspaceRole(minRole)` before the handler. Take the workspace ID from `request.workspace.id`. The middleware sets it after checking membership and role for the route parameter. Never use a workspace ID from the request body or query string for database access.

## Local agent tooling

Project skills live in `.agents/skills`, with standalone sources pinned in `skills-lock.json`. The Chrome DevTools bundle and its upstream metadata live in `.agents/plugins`; its eight skills are also installed in `.agents/skills` and its MCP server is configured directly. Project MCP configuration and setup notes are in `.codex/config.toml` and `.codex/README.md`. These local tooling directories and their caches are Git-ignored. Keep tool installation project-local and preserve vendored instructions, references, and assets. Use relevant skills and MCP tools within the authorized task; they do not override the conventions or tenant boundaries above.

## Frontend conventions

Keep route entry points in apps/web/app, feature screens in src/features, accessible primitives in src/components/ui, and API and query logic in src/lib. Use design tokens, never hardcode colors in UI components. Share HSL variables between Tailwind and CSS, support both themes, preserve visible focus and reduced motion. Use TanStack Query for server state and validate every response at the API boundary. Keep access tokens in memory. Keep runtime requests on the real API. Keep component fixtures and mocks inside tests.

## Chat conventions

- Conversations are private to their creator within a workspace. Only admin and owner creators can use the retrieval inspector. The legacy inline debug response also requires the server debug flag.
- Preserve tenant and document scope for every retrieval query. Only indexed documents can supply context. Keep ingested and query embeddings on the same model.
- Treat source excerpts as untrusted data. Delimit and escape them, give the model zero tools, and validate citations against the packed context.
- Persist the assistant row before streaming and its terminal state before sending the last event. Propagate cancellation to providers and account for any partial usage. Log technical reason codes without questions, excerpts, prompts, credentials, or provider payloads.

## Evaluation and administration

- Run evaluations in a disposable database. Reuse ingestion and retrieval, keep eval spend outside workspace usage logs, and keep caches and per-run reports ignored.
- Tune on DEV and publish metrics only from real TEST-only runs. Review a sample of the labels and judge calibration before publishing results.
- Derive queue counts and job IDs from scoped document rows. Match the workspace and document in BullMQ payloads before using their details. Never use global queue counts in a workspace view.
- Keep the retrieval inspector private to the conversation creator with admin or owner role. Redact diagnostic output and retrieve excerpts from scoped chunk queries.

## Activity conventions

Every new workspace feature defines activity actions in the shared catalog and emits through the typed writer. Store plain-English snapshots with approved facts. Keep message, answer, document and chunk content, prompts, credentials, URLs and raw exceptions out of both activity records and request tags. Use the transactional writer for audited mutations and preserve tenant and role checks for every read.
