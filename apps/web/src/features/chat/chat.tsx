'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { conversation, conversationPage } from '@docmind/shared/ui';
import { base, keys, useDocs, useAction } from '@/lib/data';
import { api } from '@/lib/api';
import { Modal, Failure, Loading } from '@/components/ui/base';
import { Thread } from './thread';
export function Chat({ id, conversationId }: { id: string; conversationId?: string }) {
  const path = base(id) + '/conversations',
    home = '/w/' + id + '/chat',
    r = useRouter(),
    docs = useDocs(id),
    a = useAction();
  const [query, search] = useState(''),
    [edit, setEdit] = useState<'rename' | 'delete' | null>(null);
  const list = useInfiniteQuery({
    queryKey: [...keys.endpoint(path), 'list', query.trim()],
    queryFn: ({ pageParam }) =>
      api(
        path +
          '?' +
          new URLSearchParams({
            q: query.trim(),
            ...(pageParam ? { cursor: pageParam } : {}),
          }),
        conversationPage,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const chats = list.data?.pages.flatMap((page) => page.conversations) ?? [];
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
            chats.map((c) => (
              <Link
                aria-current={c.id === conversationId ? 'page' : undefined}
                key={c.id}
                href={home + '/' + c.id}
              >
                {c.title}
              </Link>
            ))
          )}
          {list.hasNextPage && (
            <button disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              More conversations
            </button>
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
              if (edit === 'rename')
                await api(path + '/' + conversationId, conversation, 'PATCH', { title });
              else {
                await api(path + '/' + conversationId, z.undefined(), 'DELETE');
                r.push(home);
              }
              setEdit(null);
            });
          }}
        >
          {edit === 'rename' && (
            <label>
              Title
              <input
                name="title"
                required
                maxLength={120}
                defaultValue={chats.find((chat) => chat.id === conversationId)?.title}
              />
            </label>
          )}
          <button disabled={a.isPending}>Confirm</button>
        </form>
      </Modal>
    </>
  );
}
