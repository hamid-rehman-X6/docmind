'use client';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { documentSchema, type Doc } from '@docmind/shared/ui';
import { api } from '@/lib/api';
import { base, useAction, useWorkspace } from '@/lib/data';
import { Modal } from '@/components/ui/base';
export function Actions({ id, doc, details = false }: { id: string; doc: Doc; details?: boolean }) {
  const a = useAction(),
    w = useWorkspace(id),
    manage = w.data && w.data.role !== 'member',
    [open, set] = useState(false);
  const path = base(id) + '/documents/' + doc.id;
  return (
    <div className="row actions">
      {!details && <Link href={'/w/' + id + '/documents/' + doc.id}>View</Link>}
      <button
        disabled={a.isPending || doc.status === 'pending_upload'}
        onClick={() =>
          a.mutate(async () => {
            const { downloadUrl } = await api(
              path + '/download-url',
              z.object({ downloadUrl: z.url() }),
            );
            location.assign(downloadUrl);
          })
        }
      >
        Download
      </button>
      {manage && doc.status === 'failed' && (
        <button
          disabled={a.isPending}
          onClick={() => a.mutate(() => api(path + '/retry', documentSchema, 'POST'))}
        >
          Retry
        </button>
      )}
      {manage && <button onClick={() => set(true)}>Delete</button>}
      <Modal title="Delete document?" open={open} close={() => set(false)}>
        <p>{doc.filename} and its indexed passages will be removed.</p>
        <button
          disabled={a.isPending}
          onClick={() =>
            a.mutate(async () => {
              await api(path, z.undefined(), 'DELETE');
              set(false);
              if (details) location.assign('/w/' + id + '/documents');
            })
          }
        >
          Confirm delete
        </button>
      </Modal>
    </div>
  );
}
