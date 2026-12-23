# Frontend API contracts

All paths below are relative to /workspaces/:workspaceId. The browser adds /api. Schemas are in [shared UI contracts](../packages/shared/src/ui.ts). Only these routes are intercepted by the browser and Node [MSW handlers](../apps/web/src/lib/mocks/handlers.ts). Preview conversations and job changes live in the current mock instance. The real implementation needs durable storage, membership checks and workspace-scoped queries for every operation. Scope retrieval to the selected document when supplied. Reject foreign conversation, document and chunk IDs.

| Method | Path                        | Request                                 | Response                                           |
| ------ | --------------------------- | --------------------------------------- | -------------------------------------------------- |
| GET    | /conversations              | none                                    | conversation[]                                     |
| POST   | /conversations              | {title}                                 | conversation, 201                                  |
| PATCH  | /conversations/:id          | {title}                                 | conversation                                       |
| DELETE | /conversations/:id          | none                                    | 204                                                |
| GET    | /conversations/:id/messages | none                                    | message[] in chronological order                   |
| POST   | /conversations/:id/messages | prompt {text, documentId?, regenerate?} | text/event-stream                                  |
| GET    | /usage?days=7 or 30         | none                                    | usage {tokens,cost,chunks,daily,operations,models} |
| GET    | /admin/queue                | admin or owner                          | queue {waiting,active,failed,jobs}                 |
| POST   | /admin/queue/:jobId/retry   | admin or owner                          | 204                                                |
| GET    | /documents/:id/chunks       | member                                  | string[]                                           |

SSE uses named events, JSON data and a blank line between records. Send token {text}, citations [{index,chunkId,documentId,filename,page,snippet}], then done {messageId,tokensIn,tokensOut}. On failure send error {code,message}. Cancel generation when the request disconnects. Regenerate replaces the last assistant answer. Citation indices are one-based. Backend snippets must be actual source passages. Development streams are explicitly illustrative, and the mock prompt `[simulate error]` exercises a terminal stream error.

## Backend gaps

- Documents support page/limit and status, without opaque cursors, complete library totals, server-side text search or configurable ordering. Search and sort apply to the visible page. The dashboard shows a lower bound when more pages exist.
- Document responses omit uploader ID and name. Per-stage timestamps, chunk content and indexed chunk totals need endpoints.
- The upload API supplies a fixed-lived reservation. Members cannot abandon or renew a reservation explicitly. Local retries reuse the ticket and repeat completion after a successful PUT.
- Profile editing, password rotation, session inventory, invitation email, API keys and billing management have no endpoints.
- Auth cookies use Path=/auth. A narrow Next auth proxy rewrites only the cookie path, preserving HttpOnly, expiry, SameSite and Secure. Other endpoints pass through Next rewrites.
