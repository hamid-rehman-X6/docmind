'use client';
import { ApiError } from '@/lib/api';
import { Choice } from '@/components/ui/choice';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { ArrowUp, Copy, Square, BookOpen } from 'lucide-react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  conversation,
  conversationDetail,
  prompt,
  type Citation,
  type Message,
} from '@docmind/shared/ui';
import { base, keys, useWorkspace } from '@/lib/data';
import { api, request } from '@/lib/api';
import { Failure, Loading } from '@/components/ui/base';
import { Sources } from './sources';
import { RetrievalInspector } from './inspector';
import { readEvents } from './stream';
const Answer = dynamic(() => import('./answer').then((m) => m.Answer), {
  loading: () => <span role="status">Rendering answer?</span>,
});
export function Thread({
  id,
  cid,
  docs,
}: {
  id: string;
  cid?: string;
  docs: { id: string; filename: string }[];
}) {
  const path = base(id) + '/conversations',
    r = useRouter(),
    cache = useQueryClient();

  const [text, set] = useState(''),
    [scope, filter] = useState(''),
    [live, show] = useState<Message[]>([]),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [source, open] = useState<Citation | null>(null),
    [announcement, announce] = useState('');
  const [inspect, setInspect] = useState<string>();
  const workspace = useWorkspace(id);
  const canInspect = !!workspace.data && workspace.data.role !== 'member';
  const controller = useRef<AbortController | null>(null),
    end = useRef<HTMLDivElement>(null),
    stick = useRef(true);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (stick.current && busy) end.current?.scrollIntoView({ block: 'nearest' });
  }, [live, busy]);
  const historyPath = path + '/' + cid;
  const history = useInfiniteQuery({
    enabled: !!cid,
    queryKey: [...keys.endpoint(historyPath), 'thread'],
    queryFn: ({ pageParam }) =>
      api(
        historyPath + (pageParam ? '?cursor=' + encodeURIComponent(pageParam) : ''),
        conversationDetail,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: (query) =>
      !busy && query.state.data?.pages[0]?.messages.at(-1)?.status === 'streaming' ? 1200 : false,
  });
  const previous =
    history.data?.pages
      .slice()
      .reverse()
      .flatMap((page) => page.messages) ?? [];
  const regenerating =
    live.length === 1 && live[0]?.role === 'assistant' && previous.at(-1)?.role === 'assistant';
  const rows = [...(regenerating ? previous.slice(0, -1) : previous), ...live];
  async function send(value: string, regenerateId?: string) {
    if (controller.current || (!regenerateId && !value.trim())) return;
    const abort = new AbortController();
    controller.current = abort;
    wait(true);
    fail('');
    let target = cid;
    let completed = false;
    let started = false;
    try {
      const data = regenerateId
        ? undefined
        : prompt.parse({ content: value, documentIds: scope ? [scope] : undefined });
      if (!target) {
        const c = await api(path, conversation, 'POST', { title: value.trim().slice(0, 100) });
        target = c.id;
      }
      const blank: Message = {
        id: crypto.randomUUID(),
        role: 'assistant',
        status: 'streaming',
        text: '',
        citations: [],
      };
      let part = blank;
      const question: Message = {
        id: crypto.randomUUID(),
        role: 'user',
        status: 'complete',
        text: value,
        citations: [],
      };
      const update = () => show(regenerateId ? [part] : [question, part]);
      const endpoint = path + '/' + target + '/messages';
      const result = await request(
        regenerateId ? endpoint + '/' + regenerateId + '/regenerate' : endpoint,
        'POST',
        data,
        abort.signal,
      );
      for await (const ev of readEvents(result)) {
        if (ev.event === 'start') {
          started = true;
          part = { ...part, id: ev.data.messageId };
          if (!regenerateId) set('');
        }
        if (ev.event === 'token') part = { ...part, text: part.text + ev.data.text };
        if (ev.event === 'citations') part = { ...part, citations: ev.data };
        if (ev.event === 'error')
          throw new Error(
            ev.data.message + (ev.data.requestId ? ' Reference ' + ev.data.requestId + '.' : ''),
          );
        if (ev.event === 'done') {
          completed = true;
          announce('Answer complete');
        }
        update();
      }
      if (!completed) throw new Error('The stream ended early. Try again.');
    } catch (e) {
      if (!abort.signal.aborted)
        fail(
          (e instanceof Error ? e.message : 'Unable to generate answer') +
            (e instanceof ApiError && e.requestId ? ' Reference ' + e.requestId + '.' : ''),
        );
      else announce('Generation stopped');
    } finally {
      controller.current = null;
      await cache.invalidateQueries({ queryKey: keys.endpoint(path) });
      void cache.invalidateQueries({
        queryKey: ['api', 'workspaces', id],
        predicate: ({ queryKey }) => String(queryKey.at(-1)).startsWith('usage?'),
      });
      show([]);
      wait(false);
      if (target && !cid && started) r.replace('/w/' + id + '/chat/' + target);
    }
  }
  return (
    <section className="thread">
      <div
        className="messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
        }}
      >
        {history.hasNextPage && (
          <button
            disabled={history.isFetchingNextPage}
            onClick={() => {
              stick.current = false;
              void history.fetchNextPage();
            }}
          >
            Load earlier messages
          </button>
        )}
        {history.error ? (
          <Failure error={history.error} retry={history.refetch} />
        ) : cid && history.isPending ? (
          <Loading />
        ) : rows.length === 0 ? (
          <div className="chatempty">
            <BookOpen />
            <h2>Ask your documents</h2>
            <p>Choose a question or write your own.</p>
            {['Summarize the key findings.', 'Which decisions need follow-up?'].map((s) => (
              <button key={s} onClick={() => set(s)}>
                {s}
              </button>
            ))}
          </div>
        ) : (
          rows.map((m) => (
            <article
              className={'msg ' + m.role + (busy && m.id === live.at(-1)?.id ? ' streaming' : '')}
              key={m.id}
            >
              <strong>{m.role === 'user' ? 'You' : 'DocMind'}</strong>
              {m.role === 'user' ? (
                <p>{m.text}</p>
              ) : (
                <>
                  <Answer text={m.text} citations={m.citations} open={open} />
                  {m.status === 'stopped' && <small>Generation stopped</small>}
                  {m.status === 'error' && <small>Generation failed</small>}
                  {canInspect && m.status !== 'streaming' && (
                    <button type="button" onClick={() => setInspect(m.id)}>
                      Retrieval details
                    </button>
                  )}
                  <button
                    aria-label="Copy answer"
                    onClick={() =>
                      navigator.clipboard
                        .writeText(m.text)
                        .then(() => toast.success('Copied'))
                        .catch(() => toast.error('Clipboard unavailable'))
                    }
                  >
                    <Copy size={14} />
                  </button>
                </>
              )}
            </article>
          ))
        )}
        <div ref={end} />
      </div>
      {error && <p role="alert">{error}</p>}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          aria-label="Question"
          placeholder="Ask about your documents…"
          value={text}
          maxLength={8000}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
        />
        <div className="row">
          <Choice
            label="Document scope"
            value={scope || 'all'}
            onValueChange={(v) => filter(v === 'all' ? '' : v)}
            options={[
              { value: 'all', label: 'All documents' },
              ...docs.map((d) => ({ value: d.id, label: d.filename })),
            ]}
          />
          {!busy &&
            previous.at(-1)?.role === 'assistant' &&
            previous.at(-1)?.status !== 'streaming' && (
              <button type="button" onClick={() => void send('', previous.at(-1)?.id)}>
                Regenerate
              </button>
            )}
          {busy ? (
            <button type="button" onClick={() => controller.current?.abort()}>
              <Square size={14} />
              Stop
            </button>
          ) : (
            <button className="primary push" disabled={!text.trim()} aria-label="Send question">
              <ArrowUp />
            </button>
          )}
        </div>
      </form>
      <span className="sr-only" role="status">
        {announcement}
      </span>
      {inspect && (
        <RetrievalInspector id={id} messageId={inspect} close={() => setInspect(undefined)} />
      )}
      <Sources source={source} close={() => open(null)} workspaceId={id} />
    </section>
  );
}
