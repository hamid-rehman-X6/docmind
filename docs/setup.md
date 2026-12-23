# Run DocMind locally

Run all terminal commands from the repository root. On this Windows checkout, open PowerShell and use the following command to get there.

```powershell
Set-Location C:\DevProjects\Fullstack\DocMind
```

## 1. Install the tools and set up `.env`

Install Node.js 22.18 or newer, pnpm 10.30.3, and Docker with Compose. On Windows or macOS, open Docker Desktop and wait for its engine to start. Check that the tools are available.

```sh
node --version
pnpm --version
docker compose version
docker info --format "{{.ServerVersion}}"
```

Copy `.env.example` to `.env` once. To keep your existing settings if you already have `.env`, use this PowerShell command.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

On macOS or Linux, use `test -f .env || cp .env.example .env`.

Open the root `.env` file and set these values.

| Setting                                | What to enter                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD` and `DATABASE_URL` | Choose a local database password and put the same password in both settings. URL-encode it inside `DATABASE_URL` if it has reserved characters such as `@` or `#`. |
| `S3_ACCESS_KEY` and `S3_SECRET_KEY`    | Choose a local MinIO username and a password of at least eight characters. Use these to sign in to the MinIO console.                                              |
| `JWT_SECRET`                           | Paste the output of the command below.                                                                                                                             |
| `EMBEDDING_PROVIDER`                   | Keep `fake` for local indexing. This mode works with a blank `OPENAI_API_KEY`.                                                                                     |
| `CORS_ORIGIN`                          | Keep `http://localhost:3000` and use that exact URL in your browser so login and uploads work.                                                                     |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## 2. Start the full stack

Run these commands in order.

```sh
pnpm install
pnpm docker:up
pnpm db:migrate
pnpm dev
```

`pnpm docker:up` starts PostgreSQL, Redis, and MinIO in the background and waits for them to be healthy. The first run builds the MinIO image. `pnpm db:migrate` prepares the database. `pnpm dev` starts the frontend, API, and worker in one terminal. Keep that terminal open.

Open [DocMind](http://localhost:3000) or go directly to [Create an account](http://localhost:3000/register). Create an account, upload a small PDF under **Documents**, and wait for **Indexed**. In **Chat**, ask about a term from the PDF and open a citation. With `CHAT_PROVIDER=fake`, the real API streams an excerpt from the retrieved document without an OpenAI key. [Chat API examples](api.md#chat)

## 3. Run each service in a separate terminal

This is an alternative to `pnpm dev`. Use it when you want separate logs or need to restart one service. Complete the setup in step 1 and run `pnpm install` first. If `pnpm dev` is already running, stop it with Ctrl+C before starting individual apps.

Start the infrastructure and run migrations first.

```sh
pnpm docker:up
pnpm db:migrate
```

To start just a specific container, use the corresponding command. Run all three containers for the full app.

| Service    | Start individually                  | Default address  | Purpose                                                       |
| ---------- | ----------------------------------- | ---------------- | ------------------------------------------------------------- |
| PostgreSQL | `docker compose up --wait postgres` | `127.0.0.1:5432` | Stores users, workspaces, document records, and indexed text. |
| Redis      | `docker compose up --wait redis`    | `127.0.0.1:6379` | Holds jobs for the BullMQ queue.                              |
| MinIO      | `docker compose up --wait minio`    | `127.0.0.1:9000` | Stores uploaded files. [MinIO console](http://localhost:9001) |

Open three terminals at the repository root and run one command in each.

| Terminal | Command                             | What to expect                                                                                                                               |
| -------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| API      | `pnpm --filter @docmind/api dev`    | Fastify listens at `127.0.0.1:3001`. The API prepares the MinIO bucket at startup in development. [API health](http://127.0.0.1:3001/health) |
| Worker   | `pnpm --filter @docmind/worker dev` | The log says `DocMind worker is ready`. The worker takes indexing jobs from Redis and runs as a background service without a browser URL.    |
| Frontend | `pnpm --filter @docmind/web dev`    | Next.js serves the UI and forwards API requests to Fastify. [Open DocMind](http://localhost:3000)                                            |

Use these commands to check status and follow container logs.

```sh
docker compose ps
docker compose logs -f postgres redis minio
```

To inspect failed indexing jobs, run `pnpm queue:failed` from a separate terminal while Redis is running. Copy a failed job ID and run `pnpm queue:failed -- --retry JOB_ID`, replacing `JOB_ID` with that ID. Keep the worker running to process the retried job.

## Stop the stack

Press Ctrl+C in the terminal running `pnpm dev` or in each of the three app terminals. Then stop the Docker services. The containers stop and their named volumes keep your data.

```sh
pnpm docker:down
```

## Common startup issues

- **Docker daemon unavailable.** Start Docker Desktop or your Docker engine, then rerun `pnpm docker:up`. From a terminal on Windows with Docker Desktop installed, you can also use `docker desktop start`.
- **pnpm is missing or your Node version manager's pnpm shim fails.** If npm is available, replace `pnpm` at the start of a command with `npx --yes pnpm@10.30.3`. For example, install the dependencies with `npx --yes pnpm@10.30.3 install`.
- **PostgreSQL port 5432 is taken.** Set `POSTGRES_PORT=5433` and change the port in `DATABASE_URL` to `5433`. Rerun `pnpm docker:up` and `pnpm db:migrate`.
- **Login or upload fails after changing the browser URL.** Visit `http://localhost:3000` so the origin matches the default API and MinIO configuration.
- **Document stays queued.** Check the worker terminal for its ready message. The API and worker should use the same `REDIS_URL` and `QUEUE_PREFIX` from the root `.env`.
- **Windows blocks the native Next.js compiler.** Use the separate-terminal setup and replace the frontend command with the Webpack fallback below. The first request may wait for a download.

```sh
pnpm --filter @docmind/web dev --webpack --hostname 127.0.0.1
```
