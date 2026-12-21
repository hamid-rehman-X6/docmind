# DocMind API

The local API listens at `http://127.0.0.1:3001`. Run `pnpm docker:up`, `pnpm db:migrate`, and `pnpm --filter @docmind/api dev` from the repository root. Set `DATABASE_URL` and a random `JWT_SECRET` of at least 32 characters in the ignored root `.env`. The defaults are `JWT_ACCESS_TTL=15m`, `REFRESH_TTL_DAYS=30`, `NODE_ENV=development`, and `CORS_ORIGIN=http://localhost:3000`. Use an HTTPS origin and `NODE_ENV=production` in production so refresh cookies use Secure.

Send JSON request bodies with `Content-Type: application/json`. Protected requests use `Authorization: Bearer <access-token>`. Refresh and logout use the `docmind_refresh` HTTP-only cookie. The API adds `X-Request-Id` to responses and returns errors in a consistent shape.

```json
{ "error": { "code": "UNAUTHORIZED", "message": "Invalid credentials" } }
```

## Health and authentication

| Method and path       | Request                                      | Success                                                                           |
| --------------------- | -------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /health`         | None                                         | `200` with `{ "status": "ok" }` when PostgreSQL responds                          |
| `POST /auth/register` | `email`, `password`, `name`, `workspaceName` | `201` with public `user` and `workspace` objects. The workspace role is `owner`.  |
| `POST /auth/login`    | `email`, `password`                          | `200` with `{ "accessToken": "<access-token>" }` and the refresh cookie           |
| `POST /auth/refresh`  | Refresh cookie                               | `200` with `{ "accessToken": "<access-token>" }` and a replacement refresh cookie |
| `POST /auth/logout`   | Refresh cookie, if available                 | `204` and a cleared cookie                                                        |
| `GET /auth/me`        | Bearer token                                 | `200` with `user` and `workspaces`, including the role of each workspace          |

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

Complete returns `400` for a missing, expired, or mismatched upload. If Redis is unavailable it returns `503`, and the client can repeat the call. The worker will re-verify the byte hash before parsing, including when storage omits a checksum from HEAD. Delete returns `503` if S3 fails and keeps the document row for retry.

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
curl -fsS "$docs?status=queued&page=1&limit=20" -H "Authorization: Bearer $access"
```

### Storage and browser configuration

Local development uses MinIO at `S3_ENDPOINT=http://127.0.0.1:9000` with `S3_FORCE_PATH_STYLE=true`. Set `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, and `S3_SECRET_KEY` in the root `.env`. The API accepts the previous local credential names as aliases. In production, leave `S3_ENDPOINT` blank for AWS S3, set `S3_FORCE_PATH_STYLE=false`, and provision a private bucket in `S3_REGION`. Leave both credential values unset to use the AWS credential provider chain. Set `REDIS_URL` for BullMQ and match `QUEUE_PREFIX` (default `bull`) between producers and future consumers.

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
