'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CloudUpload, FileText } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { documentSchema } from '@docmind/shared/ui';
import { base, useRead, active } from '@/lib/data';
import { ApiError } from '@/lib/api';
import { transfer, type Attempt } from './transfer';
function Processing({ id, doc }: { id: string; doc: string }) {
  const q = useRead(base(id) + '/documents/' + doc, documentSchema, (d) => !d || active(d.status));
  return (
    <Link href={'/w/' + id + '/documents/' + doc}>
      {q.data?.status ?? 'Processing'} · View file
    </Link>
  );
}
function FileRow({ file, id }: { file: File; id: string }) {
  const [revision, retry] = useState(0),
    [state, set] = useState({ status: 'waiting', pct: 0, detail: '', doc: '' });
  const attempt = useRef<Attempt>({}),
    controller = useRef<AbortController | null>(null),
    cache = useQueryClient(),
    reduce = useReducedMotion();
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    let mounted = true;
    const timer = setTimeout(() => {
      void transfer(id, file, attempt.current, c.signal, (status, pct = 0) => {
        if (mounted) set({ status, pct, detail: '', doc: '' });
      })
        .then((d) => {
          if (mounted) set({ status: 'processing', doc: d.id, pct: 100, detail: '' });
          void cache.invalidateQueries();
        })
        .catch((e: unknown) => {
          if (mounted)
            set({
              status: c.signal.aborted
                ? 'cancelled'
                : e instanceof ApiError && e.documentId
                  ? 'duplicate'
                  : 'failed',
              pct: 0,
              detail: e instanceof Error ? e.message : 'Upload failed',
              doc: e instanceof ApiError ? (e.documentId ?? '') : '',
            });
        });
    }, 0);
    return () => {
      mounted = false;
      clearTimeout(timer);
      c.abort();
    };
  }, [revision, id, file, cache]);
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      className="listrow"
    >
      <FileText />
      <div>
        <strong>{file.name}</strong>
        <small role="status">
          {state.status === 'processing' && state.doc ? (
            <Processing id={id} doc={state.doc} />
          ) : (
            state.status
          )}
        </small>
        {state.detail && <small>{state.detail}</small>}
        {state.status === 'duplicate' && (
          <Link href={'/w/' + id + '/documents/' + state.doc}>View existing document</Link>
        )}
        {state.status === 'uploading' && (
          <progress aria-label={'Uploading ' + file.name} max={100} value={state.pct} />
        )}
      </div>
      {['failed', 'cancelled'].includes(state.status) ? (
        <button onClick={() => retry(revision + 1)}>Retry</button>
      ) : (
        ['waiting', 'hashing', 'uploading'].includes(state.status) && (
          <button onClick={() => controller.current?.abort()}>Cancel</button>
        )
      )}
    </motion.div>
  );
}
export function Dropzone({ id }: { id: string }) {
  const [files, set] = useState<{ key: string; file: File }[]>([]),
    [drag, over] = useState(false),
    input = useRef<HTMLInputElement>(null);
  function add(list: FileList | null) {
    if (list)
      set((v) => [...v, ...Array.from(list, (file) => ({ key: crypto.randomUUID(), file }))]);
  }
  return (
    <section>
      <div
        className={'dropzone ' + (drag ? 'drag' : '')}
        onDragOver={(e) => {
          e.preventDefault();
          over(true);
        }}
        onDragLeave={() => over(false)}
        onDrop={(e) => {
          e.preventDefault();
          over(false);
          add(e.dataTransfer.files);
        }}
      >
        <CloudUpload />
        <div>
          <strong>Drop documents here</strong>
          <small>PDF, DOCX, Markdown or text · 25 MiB per file</small>
        </div>
        <button onClick={() => input.current?.click()}>Upload</button>
        <input
          aria-label="Upload files"
          hidden
          ref={input}
          type="file"
          accept=".pdf,.txt,.md,.docx"
          multiple
          onChange={(e) => {
            add(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {files.map((f) => (
        <FileRow key={f.key} file={f.file} id={id} />
      ))}
    </section>
  );
}
