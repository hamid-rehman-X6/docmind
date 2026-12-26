import { z } from 'zod';
import {
  activityCatalog,
  type ActivityAction,
  type ActivityDetails,
  actorTypes,
  targetTypes,
} from './catalog.ts';
import type { ActivityErrorCode } from './errors.ts';
export type { ActivityAction, ActivityDetails } from './catalog.ts';
export { activityCatalog } from './catalog.ts';
export { activityErrors, classifyActivityError } from './errors.ts';

export type ActivityContext = {
  workspaceId: string;
  occurredAt?: string;
  actorType?: (typeof actorTypes)[number];
  actorUserId?: string;
  actorLabel?: string;
  targetType?: (typeof targetTypes)[number];
  targetId?: string;
  targetLabel?: string;
  requestId?: string;
  correlationId?: string;
  jobId?: string;
  ipAddress?: string;
  userAgent?: string;
  durationMs?: number;
  dedupeKey?: string;
  errorCode?: ActivityErrorCode;
};

const reference = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,95}$/i);
export const validRequestId = (value: unknown) =>
  typeof value === 'string' && !sensitive.test(value) ? reference.safeParse(value).data : undefined;
const sensitive =
  /(?:https?:\/\/|s3:\/\/|www\.|arn:aws:|amazonaws\.com|localhost|x-amz-(?:signature|credential)|workspaces\/[\da-f-]{36}\/documents\/|\b(?:subject|from|to):\s+[^;]+@|\b(?:password|cookie|token|authorization|api[_ -]?key|presigned|prompt|stack trace)\s*[:=]|\bbearer\s+[\w.-]+|\bsk-[\w-]{10,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN|\b(?:SELECT|INSERT|UPDATE|DELETE)\b.+\b(?:FROM|INTO|SET|WHERE)\b|[\w-]+\.(?:internal|local|corp)\b)/i;

export function activityLabel(value: string | undefined, fallback: string, limit = 80) {
  if (!value || sensitive.test(value)) return fallback;
  const normalized = value
    .replace(/[\p{Cc}\p{Cf}<>*`_[\]\\]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(normalized).slice(0, limit).join('') || fallback;
}

export function buildActivityEvent<K extends ActivityAction>(
  action: K,
  payload: ActivityContext & { details: ActivityDetails<K> },
  options: { debug?: boolean; production?: boolean } = {},
) {
  if (!Object.hasOwn(activityCatalog, action)) throw new Error('Unknown activity event.');
  const entry = activityCatalog[action];
  if (entry.severity === 'debug' && !options.debug) return undefined;
  const raw = payload.details;
  const details: Record<string, string | number> = options.production
    ? entry.schema.strip().parse(raw)
    : entry.schema.parse(raw);
  for (const value of Object.values(details)) {
    if (typeof value === 'string' && sensitive.test(value))
      throw new Error('Unsafe activity detail.');
  }
  if (new TextEncoder().encode(JSON.stringify(details)).length > 4096)
    throw new Error('Activity details exceed the size limit.');
  const actorType = payload.actorType ?? 'user';
  const actorLabel = activityLabel(
    payload.actorLabel,
    { user: 'A workspace member', system: 'DocMind', worker: 'The worker', api: 'DocMind' }[
      actorType
    ],
  );
  const targetLabel =
    payload.targetType === 'conversation'
      ? 'a conversation'
      : activityLabel(
          payload.targetLabel,
          {
            document: 'a document',
            member: 'a member',
            workspace: 'the workspace',
            job: 'a processing job',
            account: 'an account',
            export: 'workspace activity',
          }[payload.targetType ?? 'workspace'],
        );
  const requestId = validRequestId(payload.requestId);
  const errorCode =
    payload.errorCode ??
    entry.error ??
    (entry.outcome === 'failure' ? 'INTERNAL_ERROR' : undefined);
  const summarize = entry.summary as (
    labels: { actor: string; target: string; reference: string },
    data: typeof details,
  ) => string;
  const summary = summarize(
    { actor: actorLabel, target: targetLabel, reference: requestId ?? 'unavailable' },
    details,
  );
  const technicalAgent =
    payload.userAgent && !sensitive.test(payload.userAgent)
      ? activityLabel(payload.userAgent, '', 192)
      : undefined;
  const secure = entry.category === 'auth' || entry.category === 'security';
  return {
    workspaceId: payload.workspaceId,
    occurredAt: payload.occurredAt ?? new Date().toISOString(),
    action,
    category: entry.category,
    severity: entry.severity,
    outcome: entry.outcome,
    actorType,
    actorUserId: payload.actorUserId,
    actorLabel,
    targetType: payload.targetType,
    targetId: payload.targetId,
    targetLabel,
    summary: summary.length > 240 ? summary.slice(0, 238).trimEnd() + '…' : summary,
    explanation: errorCode ? entry.explanation(errorCode) : undefined,
    hint: errorCode ? entry.hint(errorCode) : undefined,
    details,
    errorCode,
    requestId,
    correlationId: validRequestId(payload.correlationId) ?? requestId,
    jobId: validRequestId(payload.jobId),
    durationMs:
      payload.durationMs === undefined
        ? undefined
        : Math.min(2147483647, Math.max(0, Math.round(payload.durationMs))),
    ipAddress:
      secure && z.union([z.ipv4(), z.ipv6()]).safeParse(payload.ipAddress).success
        ? payload.ipAddress
        : undefined,
    userAgent: secure ? technicalAgent : undefined,
    dedupeKey:
      validRequestId(payload.dedupeKey) ??
      (payload.dedupeKey?.match(/^[a-z0-9._:-]{1,200}$/i) ? payload.dedupeKey : undefined),
  };
}
