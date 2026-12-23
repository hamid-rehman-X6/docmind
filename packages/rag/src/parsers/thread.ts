import { parentPort, workerData } from 'node:worker_threads';
import { PermanentIngestionError } from '../ingestion/errors.ts';
import { parseInThread } from './registry.ts';
import type { ParsedDocument, ParseInput } from './types.ts';

export type ParseReply =
  { document: ParsedDocument } | { failure: PermanentIngestionError['code'] | null };

try {
  const document = await parseInThread(workerData as ParseInput);
  parentPort?.postMessage({ document } satisfies ParseReply);
} catch (error) {
  parentPort?.postMessage({
    failure: error instanceof PermanentIngestionError ? error.code : null,
  } satisfies ParseReply);
}
