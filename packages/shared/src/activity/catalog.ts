import { z } from 'zod';
import { activityErrors, type ActivityErrorCode } from './errors.ts';

export const categories = [
  'auth',
  'workspace',
  'member',
  'document',
  'ingestion',
  'chat',
  'retrieval',
  'usage',
  'security',
  'system',
] as const;
export const severities = ['debug', 'info', 'warning', 'error', 'critical'] as const;
export const outcomes = ['success', 'failure', 'skipped', 'info'] as const;
export const targetTypes = [
  'document',
  'conversation',
  'member',
  'workspace',
  'job',
  'account',
  'export',
] as const;
export const actorTypes = ['user', 'system', 'worker', 'api'] as const;
type Category = (typeof categories)[number];
type Severity = (typeof severities)[number];
type Outcome = (typeof outcomes)[number];
type Visibility = 'admin' | 'own' | 'workspace';
type Labels = { actor: string; target: string; reference: string };
const count = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const model = z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,79}$/i);
const role = z.enum(['owner', 'admin', 'member']);
const money = z.number().nonnegative().max(100000);
const dependency = z.enum(['database', 'redis', 's3', 'openai', 'embedding', 'llm', 'reranker']);
const readableSize = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KB'
      : (bytes / 1048576).toFixed(1) + ' MB';
const seconds = (ms: number) => (ms / 1000).toFixed(1) + ' s';

function event<S extends z.ZodRawShape>(
  category: Category,
  visibility: Visibility,
  fields: S,
  summary: (labels: Labels, details: z.output<z.ZodObject<S>>) => string,
  options: { severity?: Severity; outcome?: Outcome; error?: ActivityErrorCode } = {},
) {
  return {
    category,
    visibility,
    schema: z.strictObject(fields),
    summary,
    severity: options.severity ?? 'info',
    outcome: options.outcome ?? 'success',
    error: options.error,
    explanation: (code: ActivityErrorCode) => activityErrors[code].explanation,
    hint: (code: ActivityErrorCode) => activityErrors[code].hint,
  };
}
const warning = { severity: 'warning', outcome: 'failure' } as const;
const error = { severity: 'error', outcome: 'failure' } as const;
const skipped = { outcome: 'skipped', severity: 'debug' } as const;
export const activityCatalog = {
  'auth.registered': event('auth', 'admin', {}, ({ actor }) => actor + ' registered an account.'),
  'auth.login.success': event('auth', 'admin', {}, ({ actor }) => actor + ' signed in.'),
  'auth.login.failed': event(
    'auth',
    'admin',
    {},
    ({ actor }) => 'Sign-in failed for ' + actor + ' because the credentials were invalid.',
    warning,
  ),
  'auth.logout': event('auth', 'admin', {}, ({ actor }) => actor + ' signed out.'),
  'auth.token.reuse_detected': event(
    'security',
    'admin',
    {},
    ({ actor }) => 'A session token was reused, so all sessions for ' + actor + ' were signed out.',
    warning,
  ),
  'auth.rate_limited': event(
    'security',
    'admin',
    { count },
    ({ actor }, d) => d.count + ' requests from ' + actor + ' were limited.',
    warning,
  ),
  'workspace.created': event(
    'workspace',
    'own',
    {},
    ({ actor, target }) => actor + ' created ' + target + '.',
  ),
  'workspace.renamed': event(
    'workspace',
    'own',
    {},
    ({ actor, target }) => actor + ' renamed the workspace to ' + target + '.',
  ),
  'workspace.deleted-requested': event(
    'workspace',
    'admin',
    {},
    ({ actor, target }) => actor + ' requested deletion of ' + target + '.',
  ),
  'member.added': event(
    'member',
    'admin',
    { role },
    ({ actor, target }, d) => actor + ' added ' + target + ' as ' + d.role + '.',
  ),
  'member.role.changed': event(
    'member',
    'admin',
    { role },
    ({ actor, target }, d) => actor + ' changed the role of ' + target + ' to ' + d.role + '.',
  ),
  'member.removed': event(
    'member',
    'admin',
    {},
    ({ actor, target }) => actor + ' removed ' + target + ' from the workspace.',
  ),
  'member.left': event('member', 'admin', {}, ({ actor }) => actor + ' left the workspace.'),
  'member.last_owner_blocked': event(
    'member',
    'admin',
    {},
    ({ actor }) => actor + ' could not remove or demote the last workspace owner.',
    warning,
  ),
  'document.upload.requested': event(
    'document',
    'workspace',
    { bytes: count },
    ({ actor, target }, d) =>
      actor + ' started uploading ' + target + ' (' + readableSize(d.bytes) + ').',
  ),
  'document.upload.completed': event(
    'document',
    'workspace',
    { bytes: count },
    ({ actor, target }, d) => actor + ' uploaded ' + target + ' (' + readableSize(d.bytes) + ').',
  ),
  'document.upload.verification_failed': event(
    'document',
    'workspace',
    {},
    ({ target }) => 'The upload of ' + target + ' could not be verified.',
    { ...warning, error: 'UPLOAD_MISSING' },
  ),
  'document.upload.duplicate_rejected': event(
    'document',
    'workspace',
    {},
    ({ actor, target }) => actor + ' tried to upload a copy of ' + target + '.',
    warning,
  ),
  'document.upload.blocked_quota': event(
    'document',
    'workspace',
    {},
    ({ actor, target }) =>
      actor + ' could not upload ' + target + ' because the workspace reached its limit.',
    { ...warning, error: 'QUOTA_EXCEEDED' },
  ),
  'document.upload.expired_cleaned': event(
    'document',
    'workspace',
    {},
    ({ target }) => 'The expired upload of ' + target + ' was cleaned up.',
    { severity: 'warning', error: 'UPLOAD_EXPIRED' },
  ),
  'document.download_link.created': event(
    'document',
    'own',
    {},
    ({ actor, target }) => actor + ' requested a download for ' + target + '.',
  ),
  'document.retry.requested': event(
    'document',
    'workspace',
    {},
    ({ actor, target }) => actor + ' requested another attempt to process ' + target + '.',
  ),
  'document.deleted': event(
    'document',
    'workspace',
    {},
    ({ actor, target }) => actor + ' deleted ' + target + '.',
  ),
  'document.bulk_retry': event(
    'document',
    'own',
    { retried: count, skipped: count, unavailable: count },
    ({ actor }, d) => actor + ' retried ' + d.retried + ' failed documents.',
  ),
  'ingestion.queued': event(
    'ingestion',
    'workspace',
    {},
    ({ target }) => target + ' was queued for processing.',
  ),
  'ingestion.started': event(
    'ingestion',
    'workspace',
    { attempt: count, maxAttempts: count },
    ({ target }, d) =>
      'Processing of ' + target + ' started (attempt ' + d.attempt + ' of ' + d.maxAttempts + ').',
  ),
  'ingestion.stage.parsing.completed': event(
    'ingestion',
    'workspace',
    { pages: count, characters: count },
    ({ target }, d) =>
      'The worker read ' +
      d.pages +
      ' pages and ' +
      d.characters.toLocaleString('en') +
      ' characters from ' +
      target +
      '.',
  ),
  'ingestion.stage.chunking.completed': event(
    'ingestion',
    'workspace',
    { chunks: count, tokens: count, elapsedMs: count },
    ({ target }, d) =>
      target +
      ' was split into ' +
      d.chunks +
      ' sections (about ' +
      d.tokens.toLocaleString('en') +
      ' tokens) in ' +
      seconds(d.elapsedMs) +
      '.',
  ),
  'ingestion.stage.embedding.completed': event(
    'ingestion',
    'workspace',
    { batches: count, tokens: count, costUsd: money, elapsedMs: count },
    ({ target }, d) =>
      'The worker prepared ' + target + ' for search in ' + d.batches + ' batches.',
  ),
  'ingestion.indexed': event(
    'ingestion',
    'workspace',
    { chunks: count, tokens: count, elapsedMs: count },
    ({ target }, d) =>
      target +
      ' is ready after indexing ' +
      d.chunks +
      ' sections in ' +
      seconds(d.elapsedMs) +
      '.',
  ),
  'ingestion.attempt.failed': event(
    'ingestion',
    'workspace',
    { attempt: count, maxAttempts: count, retryInMs: count },
    ({ target }, d) =>
      'Processing of ' +
      target +
      ' failed on attempt ' +
      d.attempt +
      ' of ' +
      d.maxAttempts +
      ' and will retry in ' +
      seconds(d.retryInMs) +
      '.',
    warning,
  ),
  'ingestion.failed.permanent': event(
    'ingestion',
    'workspace',
    { stage: z.enum(['download', 'parsing', 'chunking', 'embedding', 'storage']), attempt: count },
    ({ target }, d) =>
      'Processing of ' +
      target +
      ' failed during ' +
      d.stage +
      ' and will not be retried automatically.',
    error,
  ),
  'ingestion.discarded': event(
    'ingestion',
    'workspace',
    {},
    ({ target }) => 'The worker skipped processing for ' + target + '.',
    skipped,
  ),
  'ingestion.hash.mismatch': event(
    'ingestion',
    'workspace',
    {},
    ({ target }) =>
      'The worker stopped processing ' + target + ' because the uploaded file did not match.',
    { ...error, error: 'HASH_MISMATCH' },
  ),
  'ingestion.quota.blocked': event(
    'ingestion',
    'workspace',
    {},
    ({ target }) => 'Processing of ' + target + ' exceeded the workspace allowance.',
    { ...warning, error: 'QUOTA_EXCEEDED' },
  ),
  'chat.conversation.created': event(
    'chat',
    'own',
    {},
    ({ actor, target }) => actor + ' created ' + target + '.',
  ),
  'chat.conversation.renamed': event(
    'chat',
    'own',
    {},
    ({ actor, target }) => actor + ' renamed ' + target + '.',
  ),
  'chat.conversation.deleted': event(
    'chat',
    'own',
    {},
    ({ actor, target }) => actor + ' deleted ' + target + '.',
  ),
  'chat.message.answered': event(
    'chat',
    'own',
    { elapsedMs: count, tokens: count, sources: count, model: model.optional() },
    ({ actor, target }, d) =>
      actor +
      ' asked a question in ' +
      target +
      ' (answered in ' +
      seconds(d.elapsedMs) +
      ' with ' +
      d.sources +
      ' sources).',
  ),
  'chat.message.not_found': event(
    'chat',
    'own',
    { tokens: count },
    ({ target }) => 'A question in ' + target + ' had no matching sources.',
    { outcome: 'skipped' },
  ),
  'chat.message.stopped': event(
    'chat',
    'own',
    { tokens: count },
    ({ actor, target }) => actor + ' stopped an answer in ' + target + '.',
    { outcome: 'skipped' },
  ),
  'chat.message.failed': event(
    'chat',
    'own',
    { tokens: count },
    ({ target }) => 'A question in ' + target + ' could not be answered.',
    { ...error, error: 'LLM_UNAVAILABLE' },
  ),
  'chat.regenerate.requested': event(
    'chat',
    'own',
    {},
    ({ actor, target }) => actor + ' requested another answer in ' + target + '.',
  ),
  'retrieval.rerank.fallback': event(
    'retrieval',
    'own',
    { elapsedMs: count },
    ({ target }) => 'Search for ' + target + ' kept the original order after refinement failed.',
    { ...warning, error: 'RERANKER_FAILED' },
  ),
  'retrieval.rerank.slow': event(
    'retrieval',
    'own',
    { elapsedMs: count },
    ({ target }, d) => 'Search refinement for ' + target + ' took ' + seconds(d.elapsedMs) + '.',
    { severity: 'warning', outcome: 'info' },
  ),
  'usage.quota.threshold_80': event(
    'usage',
    'admin',
    { used: count, quota: count },
    () => 'The workspace reached 80% of its monthly token allowance.',
    { severity: 'warning', error: 'QUOTA_EXCEEDED' },
  ),
  'usage.quota.threshold_100': event(
    'usage',
    'admin',
    { used: count, quota: count },
    () => 'The workspace reached its monthly token allowance.',
    { severity: 'warning', error: 'QUOTA_EXCEEDED' },
  ),
  'usage.quota.blocked': event(
    'usage',
    'admin',
    {},
    ({ target }) => 'Activity in ' + target + ' was blocked by the workspace quota.',
    { ...warning, error: 'QUOTA_EXCEEDED' },
  ),
  'security.role.denied': event(
    'security',
    'admin',
    { count },
    ({ actor }, d) => actor + ' lacked permission for ' + d.count + ' workspace requests.',
    warning,
  ),
  'security.debug.viewed': event(
    'security',
    'admin',
    {},
    ({ actor, target }) => actor + ' viewed retrieval details for ' + target + '.',
  ),
  'security.export.created': event(
    'security',
    'admin',
    { format: z.enum(['csv', 'json']), rows: count.optional() },
    ({ actor, target }, d) =>
      actor + ' started a ' + d.format.toUpperCase() + ' export of ' + target + '.',
  ),
  'system.dependency.failed': event(
    'system',
    'admin',
    { dependency },
    (_, d) => 'A request could not reach the ' + dependencyName(d.dependency) + '.',
    error,
  ),
  'system.dependency.recovered': event(
    'system',
    'admin',
    { dependency },
    (_, d) => 'The ' + dependencyName(d.dependency) + ' became available again.',
  ),
  'system.request.server_error': event(
    'system',
    'admin',
    { status: count },
    ({ reference }) => 'A request failed with a server error (reference ' + reference + ').',
    error,
  ),
  'system.job.stalled': event(
    'system',
    'admin',
    {},
    ({ target }) => 'Processing paused unexpectedly for ' + target + '.',
    warning,
  ),
} as const;
function dependencyName(key: z.output<typeof dependency>) {
  return {
    database: 'database',
    redis: 'processing queue',
    s3: 'file storage',
    openai: 'OpenAI service',
    embedding: 'search preparation service',
    llm: 'answer service',
    reranker: 'search refinement service',
  }[key];
}
export type ActivityAction = keyof typeof activityCatalog;
export type ActivityDetails<K extends ActivityAction> = z.input<
  (typeof activityCatalog)[K]['schema']
>;
