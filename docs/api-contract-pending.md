# Pending frontend API contracts

Only queue administration is mocked by MSW. The browser adds `/api` to the paths below. Queue previews are available to workspace admins and owners in the UI. The backend must authorize each real request before accessing its workspace. [Shared schemas](../packages/shared/src/ui.ts), [MSW handlers](../apps/web/src/lib/mocks/handlers.ts)

| Method | Path                                                | Response                            |
| ------ | --------------------------------------------------- | ----------------------------------- |
| GET    | `/workspaces/:workspaceId/admin/queue`              | `{ waiting, active, failed, jobs }` |
| POST   | `/workspaces/:workspaceId/admin/queue/:jobId/retry` | `204 No Content`                    |

## Contracts now implemented

Chat, chunk preview, and usage use the real API. The shared schemas and UI changed together to support cursor envelopes, chronological message pages, the `{ content, documentIds? }` request, a separate regeneration URL, and the initial SSE `start` event. Chunk previews now include page, heading, and token count. Usage preserves the existing `days` filters and chart fields and adds explicit ranges, groupings, and a UTC monthly quota object. [API contract and commands](api.md#chat)

## Backend gaps

- The document library still uses page numbers. Search and sort apply to the visible page. Uploader metadata, exact document totals, and per-stage timestamps remain pending.
- The upload API supplies a fixed-lived reservation. Local retries reuse the ticket and repeat completion after a successful PUT.
- Profile editing, password rotation, session inventory, invitation email, API keys, and billing management remain pending.
