# DocMind

DocMind is a workspace for uploading documents, following indexing progress, and asking questions with citations. The local chat provider quotes retrieved excerpts. Queue administration is available as a [development preview](docs/api-contract-pending.md).

![DocMind landing page](docs/screenshots/landing-light-1280.png)

See the [workspace screenshots](docs/screenshots), [architecture](docs/architecture.md), and [milestones](docs/plan.md).

## Local development

Install Node.js 22.18 or newer, pnpm 10.30.3, and Docker with Compose. Start Docker and follow the [local setup guide](docs/setup.md) to configure the root `.env` file. The guide also shows how to start each service in its own terminal.

```sh
pnpm install
pnpm docker:up
pnpm db:migrate
pnpm dev
```

Open [DocMind](http://localhost:3000). The API, worker, PostgreSQL, Redis, and MinIO should all be running by this point.

## Development checks

```sh
pnpm format
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
