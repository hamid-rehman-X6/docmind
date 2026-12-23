import { PermanentIngestionError } from '../ingestion/errors.ts';

export async function parseDocx(buffer: Uint8Array) {
  const { default: mammoth } = await import('mammoth');
  // Raw text extraction uses Mammoth's default denial of external file access.
  try {
    const { value } = await mammoth.extractRawText({
      buffer: Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    });
    return [{ pageNumber: 1, text: value }];
  } catch {
    throw new PermanentIngestionError('corrupt');
  }
}
