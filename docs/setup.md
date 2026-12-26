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

| Setting                                                               | What to enter                                                                                                                                                      |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD` and `DATABASE_URL`                                | Choose a local database password and put the same password in both settings. URL-encode it inside `DATABASE_URL` if it has reserved characters such as `@` or `#`. |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`        | Set your private bucket and its region. Leave the endpoint blank and keep path style `false`.                                                                      |
| `JWT_SECRET`                                                          | Paste the output of the command below.                                                                                                                             |
| `OPENAI_API_KEY`, `EMBEDDING_PROVIDER`, `CHAT_PROVIDER`, `CHAT_MODEL` | Use your OpenAI project key, the `openai` provider for both settings, and a chat model you can access.                                                             |
| `CORS_ORIGIN`                                                         | Keep `http://localhost:3000` and use that exact URL in your browser so login and uploads work.                                                                     |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## 2. Configure AWS S3

Create a dedicated general-purpose test bucket in your AWS account, with **Block Public Access** enabled and default SSE-S3 encryption. Copy its actual name and region into `.env`. Use a scoped AWS profile or short-lived credentials through the SDK credential chain. Leave `S3_ACCESS_KEY` and `S3_SECRET_KEY` blank when using `AWS_PROFILE`. If using temporary environment credentials, provide the AWS access key, secret key, and session token via `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN`. [AWS credentials for Node.js](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html), [S3 Block Public Access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html)

Grant the application principal `s3:ListBucket` on that bucket for the startup check and `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` on its objects. Set CORS under **S3 → your bucket → Permissions → Cross-origin resource sharing (CORS)**. Use the same origin as `CORS_ORIGIN`. [Required S3 permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html), [CORS configuration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html)

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-Length", "If-None-Match", "x-amz-checksum-sha256"],
    "MaxAgeSeconds": 300
  }
]
```

## 3. Start the full stack

Run these commands in order.

```sh
pnpm install
pnpm docker:up
pnpm db:migrate
pnpm dev
```

`pnpm docker:up` starts PostgreSQL and Redis in the background and waits for them to be healthy. `pnpm db:migrate` prepares the database. `pnpm dev` starts the frontend, API, and worker in one terminal. Keep that terminal open.

Open [DocMind](http://localhost:3000) or go directly to [Create an account](http://localhost:3000/register). Create an account, upload a small PDF under **Documents**, and wait for **Indexed**. In **Chat**, ask about a term from the PDF and open a citation. The worker sends document chunks to OpenAI for embedding, and chat sends the question and retrieved excerpts. Use a sample document for the first test. [Chat API examples](api.md#chat)

### Optional OpenRouter setup with NVIDIA models

Create an [OpenRouter API key](https://openrouter.ai/settings/keys) and set these values in the ignored root `.env`.

```dotenv
OPENROUTER_API_KEY=
CHAT_PROVIDER=openrouter
CHAT_MODEL=nvidia/nemotron-3.5-super-vl:free
EMBEDDING_PROVIDER=openrouter
EMBEDDING_MODEL=nvidia/nemotron-3.5-embed-8b:free
CHAT_REWRITE=false
RERANKER=none
```

Fill in `OPENROUTER_API_KEY`, then restart the API and worker. Both use the NVIDIA embed model at 1,536 dimensions. The worker embeds passages and the API embeds search queries. Files indexed with a different model stay available to keyword search. Upload an approved sample in a new workspace to test vector search with the NVIDIA index.

The NVIDIA free endpoints are for non-confidential inputs without personal data. Use sample documents for uploads and questions. If your existing Redis queue has personal documents waiting, use a fresh `QUEUE_PREFIX` for this test before starting the worker. Both processes must use the same prefix. Free endpoints have request limits. [Chat model](https://openrouter.ai/nvidia/nemotron-3.5-super-vl:free) ? [Embedding model](https://openrouter.ai/nvidia/nemotron-3.5-embed-8b:free)

## 4. Run each service in a separate terminal

This is an alternative to `pnpm dev`. Use it when you want separate logs or need to restart one service. Complete the setup in step 1 and run `pnpm install` first. If `pnpm dev` is already running, stop it with Ctrl+C before starting individual apps.

Start the infrastructure and run migrations first.

```sh
pnpm docker:up
pnpm db:migrate
```

Use the corresponding command if you only need to start one local service.

| Service    | Start individually                  | Default address  | Purpose                                                       |
| ---------- | ----------------------------------- | ---------------- | ------------------------------------------------------------- |
| PostgreSQL | `docker compose up --wait postgres` | `127.0.0.1:5432` | Stores users, workspaces, document records, and indexed text. |
| Redis      | `docker compose up --wait redis`    | `127.0.0.1:6379` | Holds jobs for the BullMQ queue.                              |

Open three terminals at the repository root and run one command in each.

| Terminal | Command                             | What to expect                                                                                                                                               |
| -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API      | `pnpm --filter @docmind/api dev`    | Fastify listens at `127.0.0.1:3001`. The API checks access to the configured S3 bucket at startup in development. [API health](http://127.0.0.1:3001/health) |
| Worker   | `pnpm --filter @docmind/worker dev` | The log says `DocMind worker is ready`. The worker takes indexing jobs from Redis and runs as a background service without a browser URL.                    |
| Frontend | `pnpm --filter @docmind/web dev`    | Next.js serves the UI and forwards API requests to Fastify. [Open DocMind](http://localhost:3000)                                                            |

Use these commands to check status and follow container logs.

```sh
docker compose ps
docker compose logs -f postgres redis
```

To inspect failed indexing jobs, run `pnpm queue:failed` from a separate terminal while Redis is running. Copy a failed job ID and run `pnpm queue:failed -- --retry JOB_ID`, replacing `JOB_ID` with that ID. Keep the worker running to process the retried job.

## Reset the local database

**This deletes every account, workspace, document record, indexed chunk, conversation, and usage record in the local `docmind` database.** Any copies of uploaded files in MinIO or S3 remain in storage. Back up the database first if you may need its data. Stop the frontend, API, and worker with Ctrl+C in their terminals. If they run in the background, stop their DocMind launcher processes before continuing.

For this checkout's background PowerShell setup, list the launchers with the following commands. Confirm they are the DocMind API, worker, and frontend before running the last line. The filter matches the project's existing background `pnpm.cmd` launchers.

```powershell
$docmindRoot = [regex]::Escape((Get-Location).Path)
$docmindLaunchers = Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" |
  Where-Object { $_.CommandLine -match "$docmindRoot.*pnpm\.cmd.*--filter @docmind/(api|worker|web) dev" }
$docmindLaunchers | Select-Object ProcessId, CommandLine
$docmindLaunchers | ForEach-Object { taskkill.exe /PID $_.ProcessId /T /F }
```

Run from the repo root in PowerShell, with your local Docker Desktop context selected. Keep your current PostgreSQL password in `.env`. Match `POSTGRES_PORT` to the port in `DATABASE_URL`. For example, this checkout uses 5433. Start a fresh shell so inherited environment settings cannot override the edited file.

```powershell
docker compose --profile minio stop minio
pnpm docker:up
if ($LASTEXITCODE -ne 0) { throw 'Could not start PostgreSQL and Redis.' }

# Check the database the migration will use. Prints only host, port, and name.
docker compose port postgres 5432
node --env-file=.env -e "const url = new URL(process.env.DATABASE_URL); console.log(url.host + url.pathname); if (!['127.0.0.1','localhost'].includes(url.hostname) || url.pathname !== '/docmind') process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'Expected the local docmind database.' }

# Confirm only after checking the displayed port and database name.
docker compose exec postgres dropdb -U docmind --maintenance-db=postgres --interactive docmind
if ($LASTEXITCODE -ne 0) { throw 'Database was not dropped.' }
docker compose exec -T postgres createdb -U docmind --owner=docmind docmind
if ($LASTEXITCODE -ne 0) { throw 'Database was not created.' }
pnpm db:migrate
```

[PostgreSQL dropdb documentation](https://www.postgresql.org/docs/17/app-dropdb.html)

Set a new `QUEUE_PREFIX`, such as `docmind-s3`, in the root `.env` to start with a fresh queue namespace. The API and worker must use the same value. Once the migration succeeds, use `pnpm dev`, register a new account, and upload the documents you want indexed.

## Isolated automated tests

The storage integration and browser tests use a local MinIO endpoint. Start the optional profile in a separate PowerShell terminal. The following credentials are only for the local test container and app processes. Use the same PostgreSQL settings as your local stack.

```powershell
$env:MINIO_ROOT_USER = 'docmind-local-test'
$env:MINIO_ROOT_PASSWORD = 'docmind-local-test-password'
$env:S3_ACCESS_KEY = $env:MINIO_ROOT_USER
$env:S3_SECRET_KEY = $env:MINIO_ROOT_PASSWORD
$env:S3_ENDPOINT = 'http://127.0.0.1:9000'
$env:S3_BUCKET = 'docmind-local-test'
$env:S3_REGION = 'us-east-1'
$env:S3_FORCE_PATH_STYLE = 'true'
$env:EMBEDDING_PROVIDER = 'fake'
$env:CHAT_PROVIDER = 'fake'
$env:RERANKER = 'none'
docker compose --profile minio up --wait
pnpm test
```

With port 3000 free, the same environment can run `pnpm --filter @docmind/web test:e2e`. Close the test terminal to discard its overrides before resuming AWS and OpenAI testing.

## Stop the stack

Press Ctrl+C in the terminal running `pnpm dev` or in each of the three app terminals. Then stop the Docker services. The containers stop and their named volumes keep your data.

```sh
pnpm docker:down
```

## Common startup issues

- **Docker daemon unavailable.** Start Docker Desktop or your Docker engine, then rerun `pnpm docker:up`. From a terminal on Windows with Docker Desktop installed, you can also use `docker desktop start`.
- **pnpm is missing or your Node version manager's pnpm shim fails.** If npm is available, replace `pnpm` at the start of a command with `npx --yes pnpm@10.30.3`. For example, install the dependencies with `npx --yes pnpm@10.30.3 install`.
- **PostgreSQL port 5432 is taken.** Set `POSTGRES_PORT=5433` and change the port in `DATABASE_URL` to `5433`. Rerun `pnpm docker:up` and `pnpm db:migrate`.
- **Login or upload fails after changing the browser URL.** Visit `http://localhost:3000` so the origin matches the configured API origin and S3 CORS rule.
- **Document stays queued.** Check the worker terminal for its ready message. The API and worker should use the same `REDIS_URL` and `QUEUE_PREFIX` from the root `.env`.
- **Windows blocks the native Next.js compiler.** Use the separate-terminal setup and replace the frontend command with the Webpack fallback below. The first request may wait for a download.

```sh
pnpm --filter @docmind/web dev --webpack --hostname 127.0.0.1
```
