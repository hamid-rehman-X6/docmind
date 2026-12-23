import { http, HttpResponse } from 'msw';
import { z } from 'zod';
import { prompt, name, type Message, type Citation } from '@docmind/shared/ui';
const root = '*/api/workspaces/:wid';
type Thread = { id: string; title: string; messages: Message[] };
const stores = new Map<string, Thread[]>();
function threads(w: unknown) {
  const k = String(w);
  let list = stores.get(k);
  if (!list) {
    list = [];
    stores.set(k, list);
  }
  return list;
}
const missing = () =>
  HttpResponse.json(
    { error: { code: 'NOT_FOUND', message: 'Conversation unavailable.' } },
    { status: 404 },
  );
const collection = root + '/conversations',
  one = collection + '/:cid';
const retryJobs = new Set<string>();
export const handlers = [
  http.get(collection, ({ params }) =>
    HttpResponse.json(threads(params.wid).map(({ id, title }) => ({ id, title }))),
  ),
  http.post(collection, async ({ params, request }) => {
    const { title } = z.object({ title: name }).parse(await request.json());
    const item = { id: crypto.randomUUID(), title, messages: [] };
    threads(params.wid).unshift(item);
    return HttpResponse.json(item, { status: 201 });
  }),
  http.patch(one, async ({ params, request }) => {
    const t = threads(params.wid).find((x) => x.id === params.cid);
    if (!t) return missing();
    t.title = z.object({ title: name }).parse(await request.json()).title;
    return HttpResponse.json(t);
  }),
  http.delete(one, ({ params }) => {
    const list = threads(params.wid),
      i = list.findIndex((x) => x.id === params.cid);
    if (i < 0) return missing();
    list.splice(i, 1);
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(one + '/messages', ({ params }) => {
    const t = threads(params.wid).find((x) => x.id === params.cid);
    return t ? HttpResponse.json(t.messages) : missing();
  }),
  http.post(one + '/messages', async ({ params, request }) => {
    const t = threads(params.wid).find((x) => x.id === params.cid);
    if (!t) return missing();
    const input = prompt.parse(await request.json());
    const docs = await fetch(
      new URL('/api/workspaces/' + params.wid + '/documents?status=indexed', request.url),
      { headers: { authorization: request.headers.get('authorization') ?? '' } },
    );
    if (!docs.ok) return new HttpResponse(null, { status: docs.status });
    const { documents } = await import('@docmind/shared/ui');
    const source = documents
      .parse(await docs.json())
      .documents.find((d) => !input.documentId || d.id === input.documentId);
    if (input.regenerate && t.messages.at(-1)?.role === 'assistant') t.messages.pop();
    if (!input.regenerate)
      t.messages.push({ id: crypto.randomUUID(), role: 'user', text: input.text, citations: [] });
    const answer = source
      ? 'This preview demonstrates a cited answer from **' +
        source.filename +
        '**. Open the reference to inspect its source [1].'
      : "I couldn't find this in your documents.";
    const citations: Citation[] = source
      ? [
          {
            index: 1,
            chunkId: crypto.randomUUID(),
            documentId: source.id,
            filename: source.filename,
            page: 1,
            snippet:
              'Example passage for the streaming preview. Live retrieval will supply the original text.',
          },
        ]
      : [];
    const messages = t.messages;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) {
        const emit = (event: string, data: unknown) =>
          c.enqueue(
            new TextEncoder().encode(
              'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n',
            ),
          );
        const words = answer.match(/\S+\s*/g) ?? [];
        let i = 0;
        function tick() {
          if (cancelled || request.signal.aborted) {
            c.close();
            return;
          }
          if (input.text === '[simulate error]') {
            emit('error', { code: 'MOCK_ERROR', message: 'Generation interrupted. Try again.' });
            c.close();
            return;
          }
          if (i < words.length) {
            emit('token', { text: words[i++] });
            timer = setTimeout(tick, 32);
          } else {
            const id = crypto.randomUUID();
            emit('citations', citations);
            messages.push({ id, role: 'assistant', text: answer, citations });
            emit('done', { messageId: id, tokensIn: input.text.length, tokensOut: words.length });
            c.close();
          }
        }
        tick();
      },
      cancel() {
        cancelled = true;
        clearTimeout(timer);
      },
    });
    return new HttpResponse(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
    });
  }),
  http.get(root + '/usage', ({ request }) => {
    const days = new URL(request.url).searchParams.get('days') === '7' ? 7 : 30;
    const daily = Array.from({ length: days }, (_, i) => ({
      date: new Date(Date.now() - (days - i - 1) * 86400000).toISOString().slice(0, 10),
      tokens: 120 + ((i * 97) % 900),
    }));
    const tokens = daily.reduce((n, d) => n + d.tokens, 0);
    return HttpResponse.json({
      tokens,
      cost: tokens * 0.000002,
      chunks: 112,
      daily,
      operations: { retrieval: tokens },
      models: { 'Preview model': tokens },
    });
  }),
  http.get(root + '/admin/queue', ({ params }) => {
    const failed = !retryJobs.has(String(params.wid));
    return HttpResponse.json({
      waiting: failed ? 0 : 1,
      active: 0,
      failed: failed ? 1 : 0,
      jobs: [
        {
          id: '00000000-0000-4000-8000-000000000001',
          state: failed ? 'failed' : 'queued',
          name: 'Preview ingestion job',
        },
      ],
    });
  }),
  http.post(root + '/admin/queue/:jid/retry', ({ params }) => {
    retryJobs.add(String(params.wid));
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(root + '/documents/:did/chunks', () =>
    HttpResponse.json([
      'Example indexed passage. The backend will return the actual source text for this document.',
    ]),
  ),
];
