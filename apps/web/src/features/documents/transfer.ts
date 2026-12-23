import { documentUploadRequest } from '@docmind/shared/ui-requests';
import { documentSchema, upload } from '@docmind/shared/ui';
import { base } from '@/lib/data';
import { request, errorOf } from '@/lib/api';
const types: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export function validateFile(file: File) {
  const mime = types[file.name.split('.').pop()?.toLowerCase() ?? ''];
  if (!mime || file.size === 0 || file.size > 25 * 1024 * 1024)
    throw new Error('Choose a nonempty PDF, TXT, MD or DOCX up to 25 MiB.');
  return mime;
}
export async function digest(file: File, signal: AbortSignal) {
  if (file.size <= 4 * 1024 * 1024) {
    return Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
      (v) => v.toString(16).padStart(2, '0'),
    ).join('');
  }
  const { sha256 } = await import('@noble/hashes/sha2.js');
  const hash = sha256.create();
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    signal.throwIfAborted();
    hash.update(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
  }
  return Array.from(hash.digest(), (v) => v.toString(16).padStart(2, '0')).join('');
}
type Ticket = ReturnType<typeof upload.parse>;
export type Attempt = { ticket?: Ticket; sent?: boolean };
function put(file: File, t: Ticket, signal: AbortSignal, progress: (n: number) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', t.uploadUrl);
    for (const [k, v] of Object.entries(t.headers))
      if (k.toLowerCase() !== 'content-length') xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => progress(Math.round((100 * e.loaded) / file.size));
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error('Storage rejected the upload.'));
    xhr.onerror = () => reject(new Error('Storage connection failed.'));
    xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}
export async function transfer(
  id: string,
  file: File,
  state: Attempt,
  signal: AbortSignal,
  update: (s: string, n?: number) => void,
) {
  const mimeType = validateFile(file),
    path = base(id) + '/documents';
  if (!state.ticket) {
    update('hashing');
    const sha256 = await digest(file, signal);
    signal.throwIfAborted();
    const r = await request(
      path + '/upload-url',
      'POST',
      documentUploadRequest.parse({ filename: file.name, mimeType, sizeBytes: file.size, sha256 }),
      signal,
    );
    state.ticket = upload.parse(await r.json());
  }
  if (!state.sent) {
    update('uploading', 0);
    await put(file, state.ticket, signal, (n) => update('uploading', n));
    state.sent = true;
  }
  update('processing');
  const r = await request(
    path + '/' + state.ticket.documentId + '/complete',
    'POST',
    undefined,
    signal,
  );
  if (!r.ok) throw await errorOf(r);
  return documentSchema.parse(await r.json());
}
