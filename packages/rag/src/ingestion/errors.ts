const messages = {
  unsupported: 'Unsupported document type.',
  corrupt: 'The document could not be read. Check that the file is valid and unencrypted.',
  scanned: 'No extractable text (scanned document?). OCR is not supported yet.',
  empty: 'No extractable text.',
  pages: 'The document exceeds the page limit.',
  characters: 'The document exceeds the extracted character limit.',
  timeout: 'Document parsing timed out.',
  parseMemory: 'The document exceeds the parser memory limit.',
  chunks: 'The document exceeds the chunk limit.',
  size: 'The file exceeds the ingestion size limit.',
  hash: 'File content does not match the uploaded hash',
  quota: 'Monthly token quota exceeded',
  dimensions: 'The embedding provider returned invalid vector dimensions or values.',
  embeddingResponse: 'The embedding provider returned an invalid response.',
  embeddingRequest: 'The embedding provider rejected the embedding request.',
  embeddingLimit: 'The input exceeds the embedding token limit.',
} as const;

export function safeIngestionFailure(value: string | null) {
  for (const [category, message] of Object.entries(messages))
    if (value === message) return { category, message };
  return { category: 'ingestion_failed', message: 'Document ingestion failed. Please retry.' };
}

export class PermanentIngestionError extends Error {
  override name = 'PermanentIngestionError';
  readonly code: keyof typeof messages;

  constructor(code: keyof typeof messages) {
    super(messages[code]);
    this.code = code;
  }
}

export class TransientIngestionError extends Error {
  override name = 'TransientIngestionError';
  readonly code: 'storage' | 'parser' | 'embeddingHttp' | 'embeddingNetwork';
  readonly status: number | undefined;

  constructor(code: TransientIngestionError['code'], status?: number) {
    super('A dependency is temporarily unavailable.');
    this.code = code;
    this.status = status;
  }
}
