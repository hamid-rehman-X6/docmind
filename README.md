# DocMind

DocMind is a workspace for uploading documents, following indexing progress, and asking questions with citations. The local chat provider quotes retrieved excerpts. Workspace queue administration and usage reporting use the same live API as chat.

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

## Evaluation

See the [evaluation methodology](docs/evals.md) and [held-out results](evals/reports/latest-summary.md).

## Formatting

From the repository root, run `pnpm format` to apply Prettier or `pnpm format:check` to check formatting without writing. CI runs the same check. Editor integrations should use the workspace version and the root configuration in `.prettierrc.json`.

## Development checks

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
