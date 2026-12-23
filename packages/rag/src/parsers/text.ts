import { PermanentIngestionError } from '../ingestion/errors.ts';

export function parseText(buffer: Uint8Array) {
  try {
    return [{ pageNumber: 1, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) }];
  } catch {
    throw new PermanentIngestionError('corrupt');
  }
}
