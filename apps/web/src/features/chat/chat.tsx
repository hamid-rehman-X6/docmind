'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { conversation } from '@docmind/shared/ui';
import { base, keys, useRead, useDocs, useAction } from '@/lib/data';
import { api } from '@/lib/api';
import { Modal, Failure, Loading } from '@/components/ui/base';
import { Thread } from './thread';
export function Chat({ id, conversationId }: { id: string; conversationId?: string }) {
  const path = base(id) + '/conversations',
    home = '/w/' + id + '/chat',
    r = useRouter(),
    qc = useQueryClient(),
    list = useRead(path, conversation.array()),
    docs = useDocs(id),
    a = useAction();
  const [query, search] = useState(''),
    [edit, setEdit] = useState<'rename' | 'delete' | null>(null);
  return (
    <>
      <h1>Workspace chat</h1>
      <div className="chatgrid">
        <aside className="chatlist">
          <Link className="btn" href={home}>
            New chat
          </Link>
          <input
            aria-label="Search conversations"
            placeholder="Search chats…"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {list.error ? (
            <Failure error={list.error} retry={list.refetch} />
          ) : list.isPending ? (
            <Loading />
          ) : (
            list.data
              ?.filter((c) => c.title.toLowerCase().includes(query.toLowerCase()))
              .map((c) => (
                <Link
                  aria-current={c.id === conversationId ? 'page' : undefined}
                  key={c.id}
                  href={home + '/' + c.id}
                >
                  {c.title}
                </Link>
              ))
          )}
          {conversationId && (
            <div className="row">
              <button onClick={() => setEdit('rename')}>Rename</button>
              <button onClick={() => setEdit('delete')}>Delete</button>
            </div>
          )}
        </aside>
        <Thread
          key={conversationId ?? id}
          id={id}
          cid={conversationId}
          docs={docs.data?.documents ?? []}
        />
      </div>
      <Modal
        title={edit === 'delete' ? 'Delete conversation?' : 'Rename conversation'}
        open={!!edit}
        close={() => setEdit(null)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const title = new FormData(e.currentTarget).get('title');
            a.mutate(async () => {
              const queryKey = keys.endpoint(path);
              await qc.cancelQueries({ queryKey, exact: true });
              const snapshot = list.data;
              if (snapshot)
                qc.setQueryData(
                  queryKey,
                  edit === 'delete'
                    ? snapshot.filter((c) => c.id !== conversationId)
                    : snapshot.map((c) =>
                        c.id === conversationId ? { ...c, title: String(title).trim() } : c,
                      ),
                );
              try {
                if (edit === 'rename')
                  await api(path + '/' + conversationId, conversation, 'PATCH', { title });
                else {
                  await api(path + '/' + conversationId, z.undefined(), 'DELETE');
                  r.push(home);
                }
              } catch (error) {
                if (snapshot) qc.setQueryData(queryKey, snapshot);
                throw error;
              }
              await qc.invalidateQueries({ queryKey: keys.endpoint(path) });
              setEdit(null);
            });
          }}
        >
          {edit === 'rename' && (
            <label>
              Title
              <input name="title" required maxLength={120} />
            </label>
          )}
          <button disabled={a.isPending}>Confirm</button>
        </form>
      </Modal>
    </>
  );
}
