# DocMind

DocMind is a multi-tenant retrieval-augmented generation (RAG) SaaS. Users create workspaces, upload documents for asynchronous indexing, and chat with their documents through streamed answers with citations.

## Stack

TypeScript and pnpm workspaces power the monorepo. The web app uses Next.js App Router and Tailwind CSS. The API uses Fastify and the worker uses BullMQ with Redis. Drizzle ORM manages PostgreSQL with pgvector. Shared schemas use Zod. Docker Compose runs PostgreSQL, Redis, and MinIO for local development. Vitest and ESLint provide test and lint tooling.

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
