import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import { activityPage, systemStatus } from '@docmind/shared/activity-contract';
import { buildApp } from '../src/app.ts';
import { activityCsvCell } from '../src/modules/activity/routes.ts';

test('activity exports quote newlines, commas, quotes and formula prefixes', () => {
  expect(activityCsvCell('=cmd("x")')).toBe('"\'=cmd(""x"")"');
  expect(activityCsvCell('one,two\nthree')).toBe('"one,two\nthree"');
  expect(activityCsvCell('  +8')).toBe('"\'  +8"');
});

const url = getOptionalDatabaseUrl();
describe.skipIf(!url)('activity API', () => {
  let fixture: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: ReturnType<typeof buildApp>;
  const id = randomUUID();
  const password = 'Test-activity-password-123';
  beforeAll(async () => {
    fixture = await createTestDatabase(url!);
    app = buildApp({
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DATABASE_URL: fixture.url,
        JWT_SECRET: 'activity-integration-test-secret-abcd',
        QUEUE_PREFIX: 'activity-' + id,
        EMBEDDING_PROVIDER: 'fake',
        CHAT_PROVIDER: 'fake',
      },
    });
  }, 30000);
  afterAll(async () => {
    await app?.close();
    await fixture?.dispose();
  }, 30000);
  async function register(prefix: string) {
    const email = prefix + '-' + id + '@example.test';
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { name: prefix, email, password, workspaceName: prefix },
    });
    expect(response.statusCode).toBe(201);
    const result = response.json<{ workspace: { id: string }; user: { id: string } }>();
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    expect(login.statusCode).toBe(200);
    return {
      ...result,
      email,
      headers: { authorization: 'Bearer ' + login.json<{ accessToken: string }>().accessToken },
    };
  }

  test('restricts activity rows and detail columns, handles references, exports, and reports a missing heartbeat', async () => {
    const owner = await register('Owner'),
      member = await register('Member');
    const path = '/workspaces/' + owner.workspace.id;
    const add = await app.inject({
      method: 'POST',
      url: path + '/members',
      headers: owner.headers,
      payload: { email: member.email, role: 'member' },
    });
    expect(add.statusCode).toBe(201);
    const correlation = 'activity-reference-123';
    const modified = await app.inject({
      method: 'PATCH',
      url: path,
      headers: { ...owner.headers, 'x-request-id': correlation },
      payload: { name: 'Activity workspace' },
    });
    expect(modified.statusCode).toBe(200);
    expect(modified.headers['x-request-id']).toBe(correlation);
    const missing = await app.inject({
      method: 'GET',
      url: path + '/activity/' + randomUUID(),
      headers: { ...owner.headers, 'x-request-id': correlation },
    });
    expect(missing.json().error.requestId).toBe(correlation);
    await vi.waitFor(async () => {
      const response = await app.inject({
        method: 'GET',
        url: path + '/activity',
        headers: owner.headers,
      });
      const feed = activityPage.parse(response.json());
      expect(
        feed.items.some(
          (row) => row.requestId === correlation && row.action === 'workspace.renamed',
        ),
      ).toBe(true);
      expect(feed.items.some((row) => row.action === 'auth.registered')).toBe(true);
    });
    const restricted = await app.inject({
      method: 'GET',
      url: path + '/activity',
      headers: member.headers,
    });
    const visible = activityPage.parse(restricted.json());
    expect(visible.items).toEqual([]);
    const fail = await app.inject({
      method: 'GET',
      url: path + '/activity/export?format=json',
      headers: member.headers,
    });
    expect(fail.statusCode).toBe(403);
    const ownerFeed = activityPage.parse(
      (await app.inject({ method: 'GET', url: path + '/activity', headers: owner.headers })).json(),
    );
    const privateEvent = ownerFeed.items.find((row) => row.action === 'auth.registered')!;
    expect(
      (
        await app.inject({
          method: 'GET',
          url: path + '/activity/' + privateEvent.id,
          headers: member.headers,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/workspaces/' + member.workspace.id + '/activity/' + privateEvent.id,
          headers: member.headers,
        })
      ).statusCode,
    ).toBe(404);
    const exported = await app.inject({
      method: 'GET',
      url: path + '/activity/export?format=json',
      headers: owner.headers,
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.body).toContain('Activity workspace');
    expect(exported.body).not.toContain(member.workspace.id);
    const status = await app.inject({
      method: 'GET',
      url: path + '/admin/system-status',
      headers: owner.headers,
    });
    const checks = systemStatus.parse(status.json()).dependencies;
    expect(checks.find((check) => check.name === 'Redis')?.online).toBe(true);
    expect(checks.find((check) => check.name === 'Worker')?.online).toBe(false);
  });
});
