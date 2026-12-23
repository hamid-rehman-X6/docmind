import { http, HttpResponse } from 'msw';

const root = '/api/workspaces/:wid/admin/queue';
const retryJobs = new Set<string>();
export const handlers = [
  http.get(root, ({ params }) => {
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
  http.post(root + '/:jid/retry', ({ params }) => {
    retryJobs.add(String(params.wid));
    return new HttpResponse(null, { status: 204 });
  }),
];
