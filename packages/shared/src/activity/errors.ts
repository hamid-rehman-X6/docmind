const issue = (
  explanation: string,
  hint: string,
  retriable = false,
  severity: 'warning' | 'error' = 'error',
) => ({ explanation, hint, retriable, severity });
export const activityErrors = {
  NO_EXTRACTABLE_TEXT: issue(
    'The file has no readable text. It may contain only scanned images.',
    'Upload a text-based file or run OCR first.',
  ),
  CORRUPT_FILE: issue(
    'The file could not be opened or read.',
    'Open the file locally and save a fresh copy.',
  ),
  UNSUPPORTED_FILE_TYPE: issue(
    'This type of file cannot be processed.',
    'Upload a PDF, DOCX, TXT or Markdown file.',
  ),
  FILE_TOO_LARGE: issue('The file exceeds the upload size limit.', 'Upload a smaller file.'),
  HASH_MISMATCH: issue(
    'The file received did not match the original upload.',
    'Upload the file again.',
  ),
  PAGE_LIMIT_EXCEEDED: issue(
    'The file contains more pages than can be processed.',
    'Split it into smaller files.',
  ),
  CHUNK_LIMIT_EXCEEDED: issue(
    'The file contains too much text to index at once.',
    'Split it into smaller files.',
  ),
  QUOTA_EXCEEDED: issue(
    'The workspace has used its available allowance.',
    'Check usage and the reset date, or contact the workspace owner.',
    false,
    'warning',
  ),
  EMBEDDING_PROVIDER_UNAVAILABLE: issue(
    'The service that prepares documents for search was unavailable.',
    'Try again shortly. If it persists, ask an administrator to check the provider.',
    true,
  ),
  EMBEDDING_RATE_LIMITED: issue(
    'The search preparation service limited requests or has no available credits.',
    'Ask an administrator to check the provider limits and balance.',
    true,
  ),
  EMBEDDING_DIMENSION_MISMATCH: issue(
    'The search service returned an unexpected result.',
    'Ask an administrator to check the embedding model.',
  ),
  LLM_UNAVAILABLE: issue(
    'The service that generates answers was unavailable.',
    'Try again shortly.',
    true,
  ),
  LLM_RATE_LIMITED: issue(
    'The answer service limited requests or has no available credits.',
    'Try again later or ask an administrator to check the provider account.',
    true,
  ),
  LLM_TIMEOUT: issue(
    'The answer exceeded the time allowed.',
    'Try asking a shorter or more specific question.',
    true,
  ),
  RERANKER_FAILED: issue(
    'The service that refines search results was unavailable. The original order was used.',
    'Ask an administrator to check the service if this recurs.',
    true,
    'warning',
  ),
  STORAGE_UNAVAILABLE: issue('File storage could not be reached.', 'Try again shortly.', true),
  DATABASE_UNAVAILABLE: issue(
    'The database could not be reached.',
    'Try again shortly or share the reference with support.',
    true,
  ),
  QUEUE_UNAVAILABLE: issue(
    'The processing queue could not be reached.',
    'Try again shortly.',
    true,
  ),
  UPLOAD_EXPIRED: issue('The time allowed for this upload ended.', 'Start a fresh upload.'),
  UPLOAD_MISSING: issue(
    'The uploaded file could not be found or verified.',
    'Upload the file again.',
  ),
  INTERNAL_ERROR: issue(
    'Something went wrong while completing the request.',
    'Share the reference with support.',
    true,
  ),
} as const;

export type ActivityErrorCode = keyof typeof activityErrors;
const aliases: Readonly<Record<string, ActivityErrorCode>> = {
  scanned: 'NO_EXTRACTABLE_TEXT',
  parser: 'CORRUPT_FILE',
  timeout: 'CORRUPT_FILE',
  parseMemory: 'FILE_TOO_LARGE',
  empty: 'NO_EXTRACTABLE_TEXT',
  parse: 'CORRUPT_FILE',
  corrupt: 'CORRUPT_FILE',
  mime: 'UNSUPPORTED_FILE_TYPE',
  unsupported: 'UNSUPPORTED_FILE_TYPE',
  size: 'FILE_TOO_LARGE',
  hash: 'HASH_MISMATCH',
  pages: 'PAGE_LIMIT_EXCEEDED',
  characters: 'CHUNK_LIMIT_EXCEEDED',
  chunks: 'CHUNK_LIMIT_EXCEEDED',
  quota: 'QUOTA_EXCEEDED',
  dimensions: 'EMBEDDING_DIMENSION_MISMATCH',
  embeddingHttp: 'EMBEDDING_PROVIDER_UNAVAILABLE',
  embeddingNetwork: 'EMBEDDING_PROVIDER_UNAVAILABLE',
  embeddingRequest: 'EMBEDDING_PROVIDER_UNAVAILABLE',
  embeddingResponse: 'EMBEDDING_PROVIDER_UNAVAILABLE',
  embeddingLimit: 'CHUNK_LIMIT_EXCEEDED',
  storage: 'STORAGE_UNAVAILABLE',
  download: 'STORAGE_UNAVAILABLE',
  UPLOAD_INVALID: 'UPLOAD_MISSING',
  UPLOAD_INCOMPLETE: 'UPLOAD_MISSING',
  GENERATION_FAILED: 'LLM_UNAVAILABLE',
  GENERATION_TIMEOUT: 'LLM_TIMEOUT',
};

export function classifyActivityError(code: unknown, status?: number): ActivityErrorCode {
  if (code === 'embeddingHttp' && status === 429) return 'EMBEDDING_RATE_LIMITED';
  if (typeof code !== 'string') return 'INTERNAL_ERROR';
  if (/^generation_[a-z_]+_429$/.test(code)) return 'LLM_RATE_LIMITED';
  if (code.startsWith('generation_')) return 'LLM_UNAVAILABLE';
  if (Object.hasOwn(activityErrors, code)) return code as ActivityErrorCode;
  return Object.hasOwn(aliases, code) ? aliases[code]! : 'INTERNAL_ERROR';
}
