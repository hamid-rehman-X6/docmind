'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUpRight, FileSearch, Layers3, ListChecks } from 'lucide-react';
import type { Citation } from '@docmind/shared/ui';
import { useWorkspace } from '@/lib/data';
import { Failure, Loading } from '@/components/ui/base';
import { Composer } from './composer';
import { ChatTurn } from './turn';
import { Sources } from './sources';
import { RetrievalInspector } from './inspector';
import { useThread } from './use-thread';

const prompts = [
  {
    icon: ListChecks,
    label: 'Summarize the key points',
    text: 'Summarize the key points in my documents.',
  },
  {
    icon: FileSearch,
    label: 'Find important dates',
    text: 'What important dates or deadlines are mentioned in my documents?',
  },
];

export function Thread({
  id,
  cid,
  docs,
  onCreated,
  historyButton,
  actions,
}: {
  id: string;
  cid?: string;
  docs?: { id: string; filename: string }[];
  onCreated: (id: string) => void;
  historyButton: ReactNode;
  actions: (title: string, busy: boolean) => ReactNode;
}) {
  const thread = useThread({ id, cid, onCreated });
  const input = useRef<HTMLTextAreaElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [source, setSource] = useState<Citation | null>(null);
  const [inspection, setInspection] = useState<string>();
  const [showLatest, setShowLatest] = useState(false);
  const workspace = useWorkspace(id);
  const canInspect = !!workspace.data && workspace.data.role !== 'member';
  const { rows, history, busy, serverBusy } = thread;
  const last = rows.at(-1);
  const currentTitle = history.data?.pages[0]?.title ?? (cid ? rows[0]?.text : undefined);
  const loading = !!cid && history.isPending && !rows.length;
  const empty = !rows.length && !loading && !history.error;
  const noDocs = docs?.length === 0;

  const rememberFocus = useCallback(() => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);

  const openSource = useCallback(
    (citation: Citation) => {
      rememberFocus();
      setSource(citation);
    },
    [rememberFocus],
  );

  function restoreFocus() {
    (returnFocus.current?.isConnected ? returnFocus.current : input.current)?.focus();
  }

  return (
    <section className="thread" aria-label="Chat conversation">
      <header className="chat-toolbar">
        {historyButton}
        <h1 title={currentTitle}>{currentTitle ?? (cid ? 'Conversation' : 'Workspace chat')}</h1>
        {actions(currentTitle ?? '', busy)}
      </header>
      <div className="chat-reading-area">
        <div
          className="messages"
          aria-label="Messages"
          role="region"
          tabIndex={0}
          ref={thread.messages}
          onScroll={(event) => {
            const el = event.currentTarget;
            const nearEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
            thread.stick.current = nearEnd;
            setShowLatest(!nearEnd);
          }}
        >
          <div className={'chat-transcript' + (empty ? ' chat-transcript-empty' : '')}>
            {history.hasNextPage && (
              <button
                className="chat-load-earlier"
                disabled={history.isFetchingNextPage}
                onClick={() => {
                  thread.stick.current = false;
                  void history.fetchNextPage();
                }}
              >
                {history.isFetchingNextPage ? 'Loading messages…' : 'Load earlier messages'}
              </button>
            )}
            {history.error && <Failure error={history.error} retry={history.refetch} />}
            {loading && <Loading />}
            {empty && (
              <div className="chatempty">
                <span className="chat-mark chat-welcome-mark">
                  <Layers3 aria-hidden="true" size={26} />
                </span>
                <h2>Ask your documents</h2>
                <p>
                  {noDocs
                    ? 'Add a document to ask questions about it here.'
                    : 'Find answers in your workspace files and see where they came from.'}
                </p>
                {noDocs ? (
                  <Link className="btn chat-add-docs" href={'/w/' + id + '/documents'}>
                    Go to documents <ArrowUpRight aria-hidden="true" />
                  </Link>
                ) : (
                  <div className="chat-prompts">
                    {prompts.map(({ icon: Icon, label, text }) => (
                      <button
                        key={label}
                        onClick={() => {
                          thread.set(text);
                          input.current?.focus({ preventScroll: true });
                        }}
                      >
                        <Icon aria-hidden="true" />
                        {label}
                        <ArrowUpRight aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {rows.map((message) => (
              <ChatTurn
                key={message.id}
                message={message}
                openSource={openSource}
                inspect={
                  canInspect && message.role === 'assistant'
                    ? () => {
                        rememberFocus();
                        setInspection(message.id);
                      }
                    : undefined
                }
                regenerate={
                  !busy && !serverBusy && last === message && message.role === 'assistant'
                    ? () => void thread.send('', message.id)
                    : undefined
                }
              />
            ))}
          </div>
        </div>
        {showLatest && rows.length > 0 && (
          <button
            type="button"
            className="chat-jump"
            onClick={() => {
              thread.stick.current = true;
              const el = thread.messages.current;
              if (el) el.scrollTop = el.scrollHeight;
              setShowLatest(false);
            }}
          >
            <ArrowDown aria-hidden="true" />
            Latest message
          </button>
        )}
      </div>
      <div className="chat-dock">
        {thread.error && (
          <p className="chat-error" role="alert">
            {thread.error}
          </p>
        )}
        <Composer
          input={input}
          text={thread.text}
          setText={thread.set}
          scope={thread.scope}
          setScope={thread.filter}
          docs={docs ?? []}
          busy={busy}
          waiting={serverBusy}
          send={() => void thread.send(thread.text)}
          stop={thread.stop}
        />
        <p className="chat-keyboard-hint">
          <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line
        </p>
      </div>
      <span className="sr-only" role="status">
        {thread.announcement}
      </span>
      {inspection && (
        <RetrievalInspector
          id={id}
          messageId={inspection}
          close={() => setInspection(undefined)}
          restoreFocus={restoreFocus}
        />
      )}
      <Sources
        source={source}
        close={() => setSource(null)}
        workspaceId={id}
        restoreFocus={restoreFocus}
      />
    </section>
  );
}
