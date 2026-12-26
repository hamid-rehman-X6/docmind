# DocMind API

The local API listens at `http://127.0.0.1:3001`. Run `pnpm docker:up`, `pnpm db:migrate`, and `pnpm --filter @docmind/api dev` from the repository root. Set `DATABASE_URL` and a random `JWT_SECRET` of at least 32 characters in the ignored root `.env`. The defaults are `JWT_ACCESS_TTL=15m`, `REFRESH_TTL_DAYS=30`, `NODE_ENV=development`, and `CORS_ORIGIN=http://localhost:3000`. Use an HTTPS origin and `NODE_ENV=production` in production so refresh cookies use Secure.

Send JSON request bodies with `Content-Type: application/json`. Protected requests use `Authorization: Bearer <access-token>`. Session checks, refresh, and logout use the `docmind_refresh` HTTP-only cookie. The API adds `X-Request-Id` to responses and returns errors in a consistent shape.

```json
{ "error": { "code": "UNAUTHORIZED", "message": "Invalid credentials" } }
```

## Health and authentication

| Method and path       | Request                                      | Success                                                                           |
| --------------------- | -------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /health`         | None                                         | `200` with `{ "status": "ok" }` when PostgreSQL responds                          |
| `POST /auth/register` | `email`, `password`, `name`, `workspaceName` | `201` with public `user` and `workspace` objects. The workspace role is `owner`.  |
| `POST /auth/login`    | `email`, `password`                          | `200` with `{ "accessToken": "<access-token>" }` and the refresh cookie           |
| `GET /auth/session`   | Refresh cookie                               | `204` for an active session. `401` and a cleared cookie for an invalid session.   |
| `POST /auth/refresh`  | Refresh cookie                               | `200` with `{ "accessToken": "<access-token>" }` and a replacement refresh cookie |
| `POST /auth/logout`   | Refresh cookie, if available                 | `204` and a cleared cookie                                                        |
| `GET /auth/me`        | Bearer token                                 | `200` with `user` and `workspaces`, including the role of each workspace          |

The session check is read-only and issues no tokens. A valid session from a mismatched browser origin receives `403 AUTH_ORIGIN_MISMATCH`. Protected requests still require an access token.

Register a test account, then log in. Use a unique email and replace `<test-password>` with a password of at least ten characters. Run these curl commands in Bash or Git Bash. The cookie jar contains a refresh token, so keep it in a temporary file.

```bash
base=http://127.0.0.1:3001
jar=$(mktemp)
curl -fsS "$base/health"
curl -fsS "$base/auth/register" --json '{"email":"demo@example.test","password":"<test-password>","name":"Demo User","workspaceName":"Demo"}'
curl -fsS -c "$jar" "$base/auth/login" --json '{"email":"demo@example.test","password":"<test-password>"}'
```

Copy `accessToken` from the login response into a shell variable. The workspace ID comes from the registration response or `/auth/me`.

```bash
access='<access-token>'
workspace='<workspace-id>'
curl -fsS "$base/auth/me" -H "Authorization: Bearer $access"
curl -fsS -X POST -b "$jar" -c "$jar" "$base/auth/refresh"
```

An example `/auth/me` response is shown below.

```json
{
  "user": { "id": "<user-id>", "email": "demo@example.test", "name": "Demo User" },
  "workspaces": [
    {
      "id": "<workspace-id>",
      "name": "Demo",
      "slug": "demo-<id>",
      "plan": "free",
      "monthlyTokenQuota": 100000,
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "role": "owner"
    }
  ]
}
```

Login and registration return `429` above five attempts per minute per IP. Duplicate registrations return `409` with a generic message. Refresh reuse returns `401` and revokes all active refresh sessions for that account.

## Workspaces

All workspace routes require a Bearer token. A valid workspace ID returns `404` to a caller who lacks membership. Members who lack permission for an action receive `403`.

| Method and path                                   | Request and permission                                                                              | Success                                                                                                                |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `POST /workspaces`                                | `{ "name": "Research" }`                                                                            | `201` with the new workspace and `role: "owner"`                                                                       |
| `GET /workspaces`                                 | Authenticated user                                                                                  | `200` with `{ "workspaces": [...] }`                                                                                   |
| `GET /workspaces/:workspaceId`                    | Member or above                                                                                     | `200` with the workspace and caller's role                                                                             |
| `PATCH /workspaces/:workspaceId`                  | `{ "name": "New name" }`, admin or owner                                                            | `200` with the updated workspace                                                                                       |
| `DELETE /workspaces/:workspaceId`                 | `{ "confirmName": "New name" }`, owner                                                              | `204`                                                                                                                  |
| `GET /workspaces/:workspaceId/members`            | Member or above                                                                                     | `200` with `{ "members": [{ "userId": "<id>", "email": "member@example.test", "name": "Member", "role": "member" }] }` |
| `POST /workspaces/:workspaceId/members`           | `{ "email": "member@example.test", "role": "member" }`, admin or owner                              | `201` with the member                                                                                                  |
| `PATCH /workspaces/:workspaceId/members/:userId`  | `{ "role": "admin" }`, owner                                                                        | `200` with `{ "userId": "<id>", "role": "admin" }`                                                                     |
| `DELETE /workspaces/:workspaceId/members/:userId` | Admin or owner for another member. Any member can remove themselves. Only owners can remove owners. | `204`                                                                                                                  |

The account for an added email must already exist. Unknown emails return `404`; email invitations are a future improvement. An admin can grant `admin` or `member`. An owner can also grant `owner`. Demoting or removing the last owner returns `409`. Workspace deletion requires the name to match exactly and cascades to owned data.

```bash
curl -fsS "$base/workspaces" -H "Authorization: Bearer $access"
curl -fsS "$base/workspaces/$workspace/members" -H "Authorization: Bearer $access"
curl -fsS -X PATCH "$base/workspaces/$workspace" -H "Authorization: Bearer $access" --json '{"name":"Renamed"}'
curl -fsS -X POST -b "$jar" -c "$jar" "$base/auth/logout"
rm -f -- "$jar"
```

## Document uploads

All document routes require a Bearer token and workspace membership. Retry and delete require admin or owner. The base path is `/workspaces/:workspaceId/documents`.

Document records in list, detail, upload completion, and retry responses include `uploadedByName`, the original uploader's current display name.

| Method and suffix               | Request                                                              | Success                                                                            |
| ------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `POST /upload-url`              | `filename`, `mimeType`, `sizeBytes`, `sha256`                        | `201` with `documentId`, `uploadUrl`, `headers`, and `expiresAt`                   |
| `POST /:documentId/complete`    | No body                                                              | `200` with document details and current status                                     |
| `GET /`                         | `page` (default 1), `limit` (default 20, max 100), optional `status` | `200` with `documents`, `page`, `limit`, and `hasMore`, newest first               |
| `GET /:documentId`              | No body                                                              | `200` with details including `status`, `errorMessage`, `pageCount`, and `attempts` |
| `GET /:documentId/download-url` | No body                                                              | `200` with `downloadUrl` and `expiresIn: 300` for a confirmed file                 |
| `POST /:documentId/retry`       | No body                                                              | `200` with the re-queued failed document and incremented `attempts`                |
| `DELETE /:documentId`           | No body                                                              | `204` after the object and row are removed                                         |

The accepted MIME types are `application/pdf`, `text/plain`, `text/markdown`, and `application/vnd.openxmlformats-officedocument.wordprocessingml.document`. Defaults are 25 MiB per file (`UPLOAD_MAX_BYTES`), 100 documents per workspace (`WORKSPACE_MAX_DOCUMENTS`), and 1 GiB per workspace (`WORKSPACE_MAX_STORAGE_BYTES`). Pending reservations count toward both workspace quotas. The document limit returns `402`. The file or storage limit returns `413`. A duplicate SHA-256 within a workspace returns `409` with the existing ID.

```json
{
  "error": {
    "code": "DUPLICATE_DOCUMENT",
    "message": "This file already exists in the workspace.",
    "documentId": "<existing-document-id>"
  }
}
```

Complete returns `400` for a missing, expired, or mismatched upload. If Redis is unavailable it returns `503`, and the client can repeat the call. The worker verifies the byte hash before parsing, including when storage omits a checksum from HEAD. Delete returns `503` if S3 fails and keeps the document row for retry.

### Upload a file with curl

Run in Git Bash with `jq`, using `base`, `access`, and `workspace` from the auth example above. The upload request uses the file's actual byte count and hash. Use a new sample file for each run because uploads deduplicate by content.

```bash
set -e
file=$(mktemp)
trap 'rm -f -- "$file"' EXIT
printf 'DocMind sample %s\n' "$(date +%s)-$RANDOM" > "$file"
sha=$(sha256sum "$file" | cut -d ' ' -f 1)
size=$(wc -c < "$file" | tr -d '[:space:]')
docs="$base/workspaces/$workspace/documents"
body=$(printf '{"filename":"sample.txt","mimeType":"text/plain","sizeBytes":%s,"sha256":"%s"}' "$size" "$sha")
upload=$(curl -fsS "$docs/upload-url" -H "Authorization: Bearer $access" --json "$body")
id=$(jq -r '.documentId' <<< "$upload")
url=$(jq -r '.uploadUrl' <<< "$upload")
checksum=$(jq -r '.headers["x-amz-checksum-sha256"]' <<< "$upload")
curl -fsS --upload-file "$file" "$url" \
  -H 'Content-Type: text/plain' -H "Content-Length: $size" \
  -H 'If-None-Match: *' -H "x-amz-checksum-sha256: $checksum"
curl -fsS -X POST "$docs/$id/complete" -H "Authorization: Bearer $access"
curl -fsS "$docs/$id" -H "Authorization: Bearer $access"
```

### Storage and browser configuration

The default local setup uses AWS S3. Isolated integration tests use the optional MinIO profile at `S3_ENDPOINT=http://127.0.0.1:9000` with `S3_FORCE_PATH_STYLE=true`. Set `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, and `S3_SECRET_KEY` in the root `.env`. The API and worker accept the previous local credential names as aliases. In production, leave `S3_ENDPOINT` blank for AWS S3, set `S3_FORCE_PATH_STYLE=false`, and provision a private bucket in `S3_REGION`. Leave both credential values unset to use the AWS credential provider chain. Set `REDIS_URL` and `QUEUE_PREFIX` (default `bull`) to the same values in the API and worker.

MinIO Community uses the Compose `MINIO_API_CORS_ALLOW_ORIGIN` setting. AWS S3 needs a bucket CORS rule like this, with your frontend origin. For browser PUT, send the returned content type, conditional header, and checksum. The browser sets the signed `Content-Length` from the `File` body automatically.

```json
[
  {
    "AllowedOrigins": ["https://app.example.com"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-Length", "If-None-Match", "x-amz-checksum-sha256"],
    "MaxAgeSeconds": 300
  }
]
```

## Chat

All chat routes require a Bearer access token and membership in the workspace. Only the conversation's creator can read, change, delete, or generate in it. This also applies to admins and owners. A workspace, conversation, message, or chunk-preview document outside the authorized scope returns 404. Document IDs in a prompt are search filters, so foreign IDs match zero chunks. Mixed lists can still match authorized IDs.

Paths are relative to `/workspaces/:workspaceId`. The browser adds `/api` through Next.js. [Shared schemas](../packages/shared/src/ui.ts), [Request schemas](../packages/shared/src/ui-requests.ts)

| Method | Path                                                            | Request and response                                                                                                                                                                      |
| ------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/conversations`                                                | Optional `{ title }`. Returns `201` with `{ id, title }`.                                                                                                                                 |
| GET    | `/conversations`                                                | Optional `q`, `limit`, `cursor`. Searches title and returns `{ conversations, nextCursor }`, newest activity first.                                                                       |
| GET    | `/conversations/:conversationId`                                | Optional `limit`, `cursor`. Returns `{ id, title, messages, nextCursor }`. The latest page is returned first, with messages in chronological order within each page.                      |
| PATCH  | `/conversations/:conversationId`                                | `{ title }`. Returns `{ id, title }`.                                                                                                                                                     |
| DELETE | `/conversations/:conversationId`                                | Returns `204`. An active generation returns `409`.                                                                                                                                        |
| POST   | `/conversations/:conversationId/messages`                       | `{ content, documentIds? }`. Trimmed content up to 8,000 characters, optional array of 1 to 20 UUIDs. Returns SSE.                                                                        |
| POST   | `/conversations/:conversationId/messages/:messageId/regenerate` | Empty body. Streams a replacement in place for the latest assistant message with the original question and document scope.                                                                |
| GET    | `/documents/:documentId/chunks`                                 | Optional `limit`, `cursor`. Returns `{ chunks, nextCursor }`. Chunks contain `content`, `page`, `heading`, and `tokenCount`. An accessible document still indexing returns an empty page. |
| GET    | `/usage`                                                        | Optional `from` and `to` as UTC ISO timestamps, `groupBy=day\|operation\|model`, or `days=7\|30` for the rolling range. Returns usage totals, period breakdowns and current-month quota.  |

Pagination defaults to 30 and accepts 1 to 100. Use the returned cursor with the same query. Null means the last page. Messages expose `id`, `role`, `text`, `status`, and `citations`. The API returns `retrievalDebug` only when `CHAT_ALLOW_DEBUG=true`, the creator has admin or owner role, and the detail request uses `?debug=true`.

Usage ranges are start-inclusive and end-exclusive with a maximum span of 366 days. Tokens combine input and output, and costs are estimates in USD. `quota` contains `{ used, quota, resetsAt }` for the current UTC calendar month regardless of the selected range. `groups` is included when `groupBy` is supplied and contains rows with `key`, `tokens`, and `cost`.

### Streaming

The response uses `text/event-stream`, with named events and a blank line between frames.

| Event       | Data                                                        |
| ----------- | ----------------------------------------------------------- |
| `start`     | `{ messageId }`                                             |
| `token`     | `{ text }`                                                  |
| `citations` | `[{ index, chunkId, documentId, filename, page, snippet }]` |
| `done`      | `{ messageId, tokensIn, tokensOut }`                        |
| `error`     | `{ code, message }`                                         |

The API sends `start` after both messages have been persisted. It sends `citations` and `done` after the final assistant state is saved. One-based citation markers point to bounded source snippets. The usage totals include query embedding, optional rewrite and reranking, and generation. A comment heartbeat is sent every 15 seconds. Disconnecting aborts the provider and persists the partial answer as `stopped`. Provider errors persist any partial text as `error` and send a safe `GENERATION_FAILED` event.

Validation and permission errors are JSON before streaming. Quota returns `402 QUOTA_EXCEEDED` with `error.resetsAt`. The per-user limit returns `429 RATE_LIMITED`. At the workspace stream cap, the API returns `429 CHAT_BUSY`. A second request for the same active conversation also receives a conflict response. [Manual curl commands for fake and OpenAI providers](chat-sse.md)

## Queue administration

All paths in this section use the workspace prefix `/workspaces/:workspaceId` and require an admin or owner. Counts are scoped document counts. Redis can supply a sanitized failure category only for a job whose workspace and document IDs match the selected row.

| Method | Path                     | Response                                                                                                                                                               |
| ------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/admin/queue/stats`     | Document status counts, average and p95 indexed processing duration, failure rate and sample size over seven days, plus oldest queued age. Durations use milliseconds. |
| GET    | `/admin/queue/failed`    | `{ items, page, hasMore }`, with error message, failure category, failure timestamp and attempts. Accepts `page` and `limit` up to 50.                                 |
| GET    | `/admin/queue/recent`    | The same page envelope, with enqueue, processing start and indexed timestamps where available.                                                                         |
| POST   | `/admin/queue/retry-all` | Confirms a bounded page snapshot. Body `{ confirm: true, documents: [{ id, attempts }] }` up to 50 unique documents. Returns `{ retried, skipped, unavailable }`.      |

The bulk action reuses the existing document retry service. Repeating a snapshot skips documents already dispatched or on a newer attempt. It can resume a dispatch that never reached Redis. A request log records the workspace, actor and outcome counts. Single retry remains `POST /documents/:documentId/retry`. The old global-shaped queue previews have been removed.

## Retrieval inspector and usage export

- `GET /messages/:messageId/debug` serves an admin or owner who created the conversation in this workspace. It returns null for an answer without a trace. It includes a bounded rewritten query, stage timings, model names, gate and fallback, token counts, and candidate positions, scores and safe snippets. Members receive 403 and messages outside the permitted conversations receive 404. Prompts and vectors are excluded.
- `GET /usage` adds zero-filled chart dates, estimated model and operation costs, `projectedMonthTokens`, and `quotaStatus` at the 80% and 100% thresholds. Admins and owners also receive the top ten users by selected-range tokens.
- `GET /usage/export.csv` streams usage rows for the same range to admins and owners. Fields are quoted and cells that could start a spreadsheet formula are neutralized.

## Workspace activity

All routes use the `/workspaces/:workspaceId` prefix and require workspace membership. Static export and summary routes are resolved before event IDs. The same visibility policy applies to feeds, related rows, summary counts, and export. Non-visible event IDs return 404.

| Method | Path                                | Result                                                                                                        |
| ------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| GET    | `/activity`                         | `{ items, nextCursor, latestCursor }` with up to 100 events                                                   |
| GET    | `/activity/:eventId`                | `{ event, related }` with up to 50 related rows                                                               |
| GET    | `/activity/summary`                 | Severity and category counts, processing and answer totals, error rate, top failing actions, and latest error |
| GET    | `/activity/export?format=csv\|json` | Admin or owner. Streams a bounded date range and row count                                                    |
| GET    | `/admin/system-status`              | Admin or owner. Dependency checks, worker heartbeat, workspace queue backlog, and recent dependency failures  |

The list accepts comma-separated or repeated `category` and `severity`, `minSeverity`, `outcome`, `actorUserId`, `targetType`, `targetId`, `correlationId`, `action`, `q`, `from`, `to`, and `limit`. Dates use ISO timestamps with a timezone and the end is exclusive. Continue backwards with `cursor`. For live events, send `after` with the last `latestCursor` to receive newer entries in chronological order. Use the opaque cursor with the same filters.

JSON errors include `error.requestId` and send the same value in `X-Request-Id`. A valid incoming request ID is preserved. Streamed chat errors also carry a reference. See [Workspace activity log](activity-log.md) for visibility and retention.
