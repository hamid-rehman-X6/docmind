'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { History, MessageSquare, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { z } from 'zod';
import { conversation, conversationPage, documents } from '@docmind/shared/ui';
import { base, keys, useRead, useAction } from '@/lib/data';
import { api } from '@/lib/api';
import { Modal, Failure, Loading } from '@/components/ui/base';
import { Thread } from './thread';

type Edit = { action: 'rename' | 'delete'; id: string; title: string };

export function Chat({ id }: { id: string }) {
  const path = base(id) + '/conversations';
  const home = '/w/' + id + '/chat';
  const router = useRouter();
  const docs = useRead(base(id) + '/documents?status=indexed&limit=100', documents);
  const mutation = useAction();
  const { conversationId: routeId } = useParams<{ conversationId?: string }>();
  const [lastRoute, setLastRoute] = useState(routeId);
  const [draft, setDraft] = useState<{ number: number; id?: string }>({ number: 0 });
  // Keep the draft thread mounted when its new conversation ID takes over the URL.
  if (routeId !== lastRoute) {
    setLastRoute(routeId);
    if (!routeId) setDraft({ number: draft.number + 1 });
  }
  const conversationId = routeId ?? draft.id;
  const threadKey = routeId && routeId !== draft.id ? routeId : 'draft-' + draft.number;
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [edit, setEdit] = useState<Edit | null>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const actionsButton = useRef<HTMLButtonElement>(null);
  const newButton = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const list = useInfiniteQuery({
    queryKey: [...keys.endpoint(path), 'list', search],
    queryFn: ({ pageParam }) =>
      api(
        path +
          '?' +
          new URLSearchParams({ q: search, ...(pageParam ? { cursor: pageParam } : {}) }),
        conversationPage,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const chats = list.data?.pages.flatMap((page) => page.conversations) ?? [];

  function newChat() {
    setShowHistory(false);
    if (!routeId && !draft.id) setDraft({ number: draft.number + 1 });
  }

  const history = (
    <>
      <label className="chat-search">
        <Search aria-hidden="true" size={16} />
        <input
          aria-label="Search conversations"
          placeholder="Search chats…"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <nav aria-label="Saved conversations" className="chat-list">
        {list.error && <Failure error={list.error} retry={list.refetch} />}
        {list.isPending && <Loading />}
        {!list.error && !list.isPending && chats.length === 0 && (
          <p className="chat-history-empty">
            {search
              ? 'No chats match your search.'
              : 'Your chats will appear here after you ask a question.'}
          </p>
        )}
        {chats.map((chat) => (
          <Link
            aria-current={chat.id === conversationId ? 'page' : undefined}
            key={chat.id}
            href={home + '/' + chat.id}
            title={chat.title}
            onClick={() => setShowHistory(false)}
          >
            <MessageSquare size={16} aria-hidden="true" />
            <span>{chat.title}</span>
          </Link>
        ))}
        {list.hasNextPage && (
          <button
            type="button"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? 'Loading chats…' : 'Load more chats'}
          </button>
        )}
      </nav>
    </>
  );

  return (
    <div className="chatgrid">
      <aside className="chat-history" aria-label="Chat history">
        <div className="chat-history-heading">
          <h2>Chat history</h2>
          <Link className="btn chat-new" href={home} ref={newButton} onClick={newChat}>
            <Plus aria-hidden="true" /> New chat
          </Link>
        </div>
        {history}
      </aside>
      <Thread
        key={threadKey}
        id={id}
        cid={conversationId}
        docs={docs.data?.documents}
        onCreated={(created) => {
          setDraft({ number: draft.number, id: created });
          router.replace(home + '/' + created, { scroll: false });
        }}
        historyButton={
          <button
            type="button"
            className="chat-icon chat-mobile-control"
            aria-label="Open chat history"
            aria-haspopup="dialog"
            ref={historyButton}
            onClick={() => setShowHistory(true)}
          >
            <History aria-hidden="true" />
          </button>
        }
        actions={(title, busy) => (
          <div className="chat-toolbar-actions">
            <Link
              className="btn chat-icon chat-mobile-control"
              aria-label="New chat"
              href={home}
              onClick={newChat}
            >
              <Plus aria-hidden="true" />
            </Link>
            {conversationId && (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger
                  className="chat-icon"
                  aria-label="Chat options"
                  title="Chat options"
                  ref={actionsButton}
                  disabled={busy}
                >
                  <MoreHorizontal aria-hidden="true" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="account-menu" align="end" sideOffset={5}>
                    <DropdownMenu.Item
                      onSelect={() => setEdit({ action: 'rename', id: conversationId, title })}
                    >
                      <Pencil aria-hidden="true" size={16} /> Rename
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="chat-destructive"
                      onSelect={() => setEdit({ action: 'delete', id: conversationId, title })}
                    >
                      <Trash2 aria-hidden="true" size={16} /> Delete
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
          </div>
        )}
      />
      {showHistory && (
        <Modal
          drawer
          title="Chat history"
          open
          close={() => setShowHistory(false)}
          restoreFocus={() => historyButton.current?.focus()}
        >
          <div className="chat-history chat-history-drawer">
            <Link className="btn chat-new" href={home} onClick={newChat}>
              <Plus aria-hidden="true" /> New chat
            </Link>
            {history}
          </div>
        </Modal>
      )}
      {edit && (
        <Modal
          title={edit.action === 'delete' ? 'Delete conversation?' : 'Rename conversation'}
          open
          close={() => setEdit(null)}
          restoreFocus={() => (actionsButton.current ?? newButton.current)?.focus()}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (mutation.isPending) return;
              const title = String(new FormData(event.currentTarget).get('title') ?? '').trim();
              mutation.mutate(async () => {
                if (edit.action === 'rename') {
                  await api(path + '/' + edit.id, conversation, 'PATCH', { title });
                } else {
                  await api(path + '/' + edit.id, z.undefined(), 'DELETE');
                  router.replace(home);
                }
                setEdit(null);
              });
            }}
          >
            {edit.action === 'rename' ? (
              <label>
                Chat name
                <input
                  name="title"
                  required
                  maxLength={120}
                  defaultValue={edit.title}
                  pattern={'.*\\S.*'}
                />
              </label>
            ) : (
              <p>This removes the chat and its messages from your history.</p>
            )}
            <div className="chat-dialog-actions">
              <button type="button" onClick={() => setEdit(null)} disabled={mutation.isPending}>
                Cancel
              </button>
              <button
                className={edit.action === 'delete' ? 'chat-destructive' : 'primary'}
                disabled={mutation.isPending}
              >
                {edit.action === 'delete' ? 'Delete chat' : 'Save name'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
