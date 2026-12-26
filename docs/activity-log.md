# Workspace activity log

Open **Activity** in a workspace. The timeline shows document and conversation activity, changes to the workspace, and failures you can act on. Filters and open event details have shareable URLs. Open **System status** as an owner or admin to check the service dependencies and workspace queue.

To see a failure on purpose, upload `packages/rag/test/fixtures/empty.pdf` from **Documents**. Once the row shows **Failed**, click its badge, or open **Activity → Problems only**. The event explains why the worker found no readable text and links to the other upload stages. You can do this with isolated test storage and fake providers.

## Event catalog

The [typed catalog](../packages/shared/src/activity/catalog.ts) defines the exact action names, default severity, outcome, details schema, and visibility.

| Category  | Events                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Auth      | Registration, successful or failed sign-in, and sign-out                                                                                               |
| Workspace | Created, renamed, and deletion requested                                                                                                               |
| Member    | Added, role changed, removed, left, and keeping the last owner                                                                                         |
| Document  | Upload requested, completed, verification failed, duplicate or quota rejection, expired upload cleanup, download link, retry, deletion, and bulk retry |
| Ingestion | Queued, started, parsed, chunked, embedded, indexed, retryable failure, final failure, skipped delivery, hash mismatch, and quota rejection            |
| Chat      | Conversation created, renamed, or deleted, answer completed, sources missing, answer stopped or failed, and regeneration requested                     |
| Retrieval | Reranking fallback and slow reranking                                                                                                                  |
| Usage     | Monthly allowance at 80% and 100%, and blocked calls                                                                                                   |
| Security  | Refresh token reuse, throttling, role denial, retrieval details opened, and exports                                                                    |
| System    | Dependency failure and recovery, scoped 5xx, and stalled jobs                                                                                          |

Debug events require `ACTIVITY_LOG_DEBUG=true`. Info covers ordinary changes and outcomes. Warnings cover degraded operation and rejected attempts. Errors are processing or service failures. Critical is reserved for failures requiring immediate attention. The [error taxonomy](../packages/shared/src/activity/errors.ts) supplies a stable code, explanation, next action, severity, and retry guidance.

## Visibility

| View                                                        | Owner and admin                                    | Member                                                                                    |
| ----------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Workspace history                                           | All catalog events in the workspace                | Their own workspace and chat actions, plus shared document and ingestion lifecycle events |
| Sensitive and service events                                | Auth, membership, security, usage, and system rows | No access                                                                                 |
| Event references, structured diagnostics, IP and user agent | Included where applicable                          | No access                                                                                 |
| Export and system status                                    | Available                                          | No access                                                                                 |

Conversation subjects use a generic label because a default title can contain the first question. Conversation details remain private to their author. Authentication events fan out only to current memberships for a known account. Activity stores explicit metadata. The technical pino logs carry the corresponding request and correlation references.

## Retention and delivery

Run `pnpm cleanup:activity` for batched retention. Ordinary events default to 90 days. Security and critical events are retained for 365 days. The retention query is workspace-scoped, and repeated runs are safe. Scheduling this script as a repeatable BullMQ job is future work. Workspace deletion cascades to the activity table, including its deletion request. The activity trigger also permits PostgreSQL to null a deleted actor's foreign key while retaining their display label. The retention mechanism is an operational safeguard within PostgreSQL. Database owners can administer schema and retention settings.

Role changes, member removals, workspace deletion, and document deletion add their activity inside the mutation transaction. The local buffer writes other events in batches. A crash or full buffer can lose operational events. Per-process rate-limit and role-denial blocks aggregate counts for up to five minutes and use a database deduplication key across writers. The API reports buffer metrics in `/health`. The worker publishes a heartbeat every 10 seconds and retains its last seen time for the status view. Optional activity can be absent when there is no safely attributable workspace.

Set `ACTIVITY_EXPORT_MAX_DAYS` and `ACTIVITY_EXPORT_MAX_ROWS` to limit exports. With no selected dates, export includes the last seven days. Summary cards cover the last 24 hours. Quota threshold events are deduplicated by workspace and month.

## Adding a catalog event

1. Pick a dot-separated action name, category, default severity, and outcome.
2. Choose a visibility policy and define the strict details schema.
3. Write a plain-English summary and map any failure to a safe explanation and hint.
4. Emit from the authorized service or worker with request and target correlation. Use the transaction-aware writer for audited mutations.
5. Test redaction, tenant scope, roles, and ordering. Update the API and activity docs when the event changes an observable contract.
