import { Worker } from 'node:worker_threads';
import { PermanentIngestionError, TransientIngestionError } from '../ingestion/errors.ts';
import type { ParseReply } from './thread.ts';
import type { ParsedDocument, ParseLimits } from './types.ts';

export type { Page, ParsedDocument, ParseLimits } from './types.ts';

export async function parse(
  buffer: Uint8Array,
  mimeType: string,
  limits: ParseLimits,
  signal?: AbortSignal,
): Promise<ParsedDocument> {
  signal?.throwIfAborted();
  const thread = new Worker(
    new URL(import.meta.url.endsWith('.ts') ? './thread.ts' : './thread.js', import.meta.url),
    {
      workerData: { buffer, mimeType, limits },
      execArgv: [],
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
      stdout: true,
      stderr: true,
    },
  );
  // Parser output can contain untrusted content and is never forwarded to the worker logger.
  thread.stdout.resume();
  thread.stderr.resume();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let exited = false;
  try {
    return await new Promise<ParsedDocument>((resolve, reject) => {
      let reply: ParseReply | undefined;
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      timeout = setTimeout(() => reject(new PermanentIngestionError('timeout')), limits.timeoutMs);
      thread.once('message', (result: ParseReply) => {
        reply = result;
      });
      thread.once('error', (error: NodeJS.ErrnoException) =>
        reject(
          error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new PermanentIngestionError('parseMemory')
            : new TransientIngestionError('parser'),
        ),
      );
      thread.once('exit', (code) => {
        exited = true;
        if (code !== 0 || !reply) reject(new TransientIngestionError('parser'));
        else if ('document' in reply) resolve(reply.document);
        else if (reply.failure) reject(new PermanentIngestionError(reply.failure));
        else reject(new TransientIngestionError('parser'));
      });
    });
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    if (!exited) await thread.terminate();
  }
}
