import { getMessageTrace, getRetrievalSnippets, type Database } from '@docmind/db';
import { retrievalTrace } from '@docmind/shared/ui';
import { NotFound } from '../../errors.ts';

export function redactDiagnostic(text: string) {
  return text
    .replace(/https?:\/\/[^\s<>]+/gi, '[link]')
    .replace(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|AKIA[A-Z0-9]{16})\b/g,
      '[redacted]',
    )
    .replace(
      /\b(?:bearer\s+|(?:api[-_ ]?key|password|token|secret)\s*[:=]\s*)[^\s,;]+/gi,
      '[redacted]',
    );
}
export function publicTrace(stored: unknown) {
  const parsed = retrievalTrace.safeParse(stored);
  if (!parsed.success) return null;
  const trace = parsed.data;
  return {
    ...trace,
    rewrittenQuery: trace.rewrittenQuery
      ? redactDiagnostic(trace.rewrittenQuery).slice(0, 480)
      : undefined,
  };
}
export async function readRetrievalDetails(
  db: Database,
  workspaceId: string,
  userId: string,
  messageId: string,
) {
  const row = await getMessageTrace(db, workspaceId, userId, messageId);
  if (!row) throw new NotFound('Message not found.');
  const trace = publicTrace(row.trace);
  if (!trace) return null;
  const excerpts = await getRetrievalSnippets(
    db,
    workspaceId,
    trace.candidates.map((candidate) => candidate.chunkId),
  );
  const byId = new Map(excerpts.map((excerpt) => [excerpt.id, excerpt]));
  return {
    ...trace,
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    candidates: trace.candidates.map((candidate) => {
      const excerpt = byId.get(candidate.chunkId);
      return {
        ...candidate,
        filename: excerpt ? redactDiagnostic(excerpt.filename) : null,
        page: excerpt?.page ?? null,
        snippet: excerpt ? redactDiagnostic(excerpt.snippet) : null,
      };
    }),
  };
}
