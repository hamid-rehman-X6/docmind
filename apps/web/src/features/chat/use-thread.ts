'use client';
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { conversation, conversationDetail, prompt, type Message } from '@docmind/shared/ui';
import { base, keys } from '@/lib/data';
import { ApiError, api, request } from '@/lib/api';
import { readEvents } from './stream';

type Turn = { question?: Message; answer: Message; savedAfter?: number };

export function useThread({
  id,
  cid,
  onCreated,
}: {
  id: string;
  cid?: string;
  onCreated: (id: string) => void;
}) {
  const path = base(id) + '/conversations',
    cache = useQueryClient();

  const [text, set] = useState(''),
    [scope, filter] = useState(''),
    [turn, show] = useState<Turn | null>(null),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [announcement, announce] = useState('');
  const controller = useRef<AbortController | null>(null),
    mounted = useRef(false),
    messages = useRef<HTMLDivElement>(null),
    stick = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);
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
      !busy &&
      query.state.status !== 'error' &&
      (turn || query.state.data?.pages[0]?.messages.at(-1)?.status === 'streaming')
        ? 1200
        : false,
  });
  const previous =
    history.data?.pages
      .slice()
      .reverse()
      .flatMap((page) => page.messages) ?? [];
  const savedIndex = turn ? previous.findIndex((message) => message.id === turn.answer.id) : -1;
  const settled =
    turn?.savedAfter !== undefined &&
    history.dataUpdatedAt >= turn.savedAfter &&
    savedIndex >= 0 &&
    previous[savedIndex]?.status !== 'streaming';
  if (settled) show(null);
  const beforeTurn = savedIndex < 0 ? previous.length : savedIndex - (turn?.question ? 1 : 0);
  const rows =
    turn && !settled
      ? [
          ...previous.slice(0, Math.max(0, beforeTurn)),
          ...(turn.question ? [turn.question] : []),
          turn.answer,
        ]
      : previous;
  const serverBusy = !busy && ((turn && !settled) || previous.at(-1)?.status === 'streaming');
  useEffect(() => {
    const el = messages.current;
    if (stick.current && el) el.scrollTop = el.scrollHeight;
  }, [turn, history.data]);

  async function send(value: string, regenerateId?: string) {
    if (controller.current || serverBusy || (!regenerateId && !value.trim())) return;
    const abort = new AbortController();
    controller.current = abort;
    wait(true);
    fail('');
    announce('Looking through your documents');
    stick.current = true;
    let target = cid;
    let completed = false;
    let started = false;
    let optimistic: Turn | null = null;
    try {
      const data = regenerateId
        ? undefined
        : prompt.parse({ content: value, documentIds: scope ? [scope] : undefined });
      optimistic = {
        question: data
          ? {
              id: crypto.randomUUID(),
              role: 'user',
              status: 'complete',
              text: data.content,
              citations: [],
            }
          : undefined,
        answer: {
          id: regenerateId ?? crypto.randomUUID(),
          role: 'assistant',
          status: 'streaming',
          text: '',
          citations: [],
        },
      };
      show(optimistic);
      if (!target) {
        const c = await api(path, conversation, 'POST', { title: value.trim().slice(0, 100) });
        target = c.id;
        if (mounted.current) onCreated(target);
        void cache.invalidateQueries({ queryKey: [...keys.endpoint(path), 'list'] });
      }
      abort.signal.throwIfAborted();
      const endpoint = path + '/' + target + '/messages';
      const result = await request(
        regenerateId ? endpoint + '/' + regenerateId + '/regenerate' : endpoint,
        'POST',
        data,
        abort.signal,
      );
      for await (const ev of readEvents(result)) {
        let answer: Message = optimistic.answer;
        if (ev.event === 'start') {
          started = true;
          answer = { ...answer, id: ev.data.messageId };
          if (!regenerateId) set((current) => (current === value ? '' : current));
        }
        if (ev.event === 'token') answer = { ...answer, text: answer.text + ev.data.text };
        if (ev.event === 'citations') answer = { ...answer, citations: ev.data };
        if (ev.event === 'error')
          throw new Error(
            ev.data.message + (ev.data.requestId ? ' Reference ' + ev.data.requestId + '.' : ''),
          );
        if (ev.event === 'done') {
          completed = true;
          announce('Answer complete');
        }
        optimistic = { ...optimistic, answer };
        show(optimistic);
        if (completed) break;
      }
      if (!completed) throw new Error('The stream ended early. Try again.');
    } catch (e) {
      if (mounted.current && !abort.signal.aborted) {
        announce('');
        fail(
          (e instanceof Error ? e.message : 'Unable to generate answer') +
            (e instanceof ApiError && e.requestId ? ' Reference ' + e.requestId + '.' : ''),
        );
      } else if (mounted.current) announce('Generation stopped');
    } finally {
      controller.current = null;
      if (mounted.current) {
        show(
          started && optimistic
            ? {
                ...optimistic,
                savedAfter: Date.now(),
                answer: {
                  ...optimistic.answer,
                  status: completed ? 'complete' : abort.signal.aborted ? 'stopped' : 'error',
                },
              }
            : null,
        );
        wait(false);
      }
      void cache.invalidateQueries({ queryKey: keys.endpoint(path) });
      void cache.invalidateQueries({
        queryKey: ['api', 'workspaces', id],
        predicate: ({ queryKey }) => String(queryKey.at(-1)).startsWith('usage?'),
      });
    }
  }
  return {
    text,
    set,
    scope,
    filter,
    history,
    rows,
    busy,
    serverBusy,
    announcement,
    error,
    messages,
    stick,
    send,
    stop: () => controller.current?.abort(),
  };
}
