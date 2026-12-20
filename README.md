# DocMind

DocMind is a scaffold for a multi-tenant document chat application. See the [architecture](docs/architecture.md) and [milestones](docs/plan.md) for the planned product.

## Local development

Use Node.js 22.18 or newer, the pnpm version pinned in `package.json`, and Docker with Compose. Copy `.env.example` to `.env` and replace the local PostgreSQL and MinIO credential placeholders. Use the same PostgreSQL password in `POSTGRES_PASSWORD` and `DATABASE_URL`, URL-encoding it in `DATABASE_URL` if it contains reserved characters. Set `JWT_SECRET` to a random value of at least 32 characters before starting the API. See [API setup and examples](docs/api.md) for the auth settings.

If port 5432 is unavailable, set `POSTGRES_PORT` to a free port in `.env` and use that port in `DATABASE_URL` too.

```sh
pnpm install
pnpm docker:up
pnpm db:migrate
pnpm dev
```

The first Compose startup builds MinIO from its pinned source release. The web app listens on port 3000, the API greeting on 3001, the MinIO S3 endpoint on 9000, and the MinIO console on 9001. The database migration enables pgvector. `pnpm docker:down` stops the services and keeps their data volumes.

If Windows Application Control blocks the native Next.js compiler, run the web app with Webpack and Next.js's WebAssembly fallback. The first request may wait for the fallback download.

```sh
pnpm --filter @docmind/web dev --webpack --hostname 127.0.0.1
```

```sh
pnpm format
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
