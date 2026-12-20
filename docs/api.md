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
