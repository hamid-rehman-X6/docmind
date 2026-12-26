import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Writable } from 'node:stream';
import { createTestDatabase, getOptionalDatabaseUrl } from '@docmind/db/testing';
import { SignJWT, decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app.ts';

const baseUrl = getOptionalDatabaseUrl();
const accessResponse = z.object({ accessToken: z.string() });
const registerResponse = z.object({
  user: z.object({ id: z.uuid() }),
  workspace: z.object({ id: z.uuid(), name: z.string() }),
});
type Response = Awaited<ReturnType<ReturnType<typeof buildApp>['inject']>>;
type RequestOptions = {
  token?: string;
  cookie?: string;
  body?: Record<string, unknown>;
  ip?: string;
  origin?: string;
};

let app: ReturnType<typeof buildApp>;
let testDatabase: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let environments: string | undefined;
let testEnv: NodeJS.ProcessEnv;
let addressIndex = 1;
const logLines: string[] = [];
const password = `test-${randomBytes(16).toString('hex')}`;

function send(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: RequestOptions = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = options.cookie;
  if (options.origin) headers.origin = options.origin;
  return app.inject({
    method,
    url,
    headers,
    payload: options.body,
    remoteAddress: options.ip ?? `127.0.0.${addressIndex++}`,
  });
}

function refreshCookie(response: Response) {
  const header = response.headers['set-cookie'];
  const value = Array.isArray(header) ? header[0] : header;
  const cookie = value?.split(';')[0];
  if (!cookie?.startsWith('docmind_refresh=')) throw new Error('Expected a refresh cookie.');
  return cookie;
}

async function register() {
  const email = `${randomUUID()}@example.test`;
  const response = await send('POST', '/auth/register', {
    body: {
      email: email.toUpperCase(),
      password,
      name: 'Test User',
      workspaceName: 'Test Workspace',
    },
  });
  expect(response.statusCode).toBe(201);
  return { ...registerResponse.parse(response.json()), email };
}

async function login(email: string) {
  const response = await send('POST', '/auth/login', { body: { email, password } });
  expect(response.statusCode).toBe(200);
  return {
    token: accessResponse.parse(response.json()).accessToken,
    cookie: refreshCookie(response),
    response,
  };
}

async function account() {
  const registered = await register();
  return { ...registered, ...(await login(registered.email)) };
}

function memberPath(workspaceId: string, userId?: string) {
  const base = `/workspaces/${workspaceId}/members`;
  return userId ? `${base}/${userId}` : base;
}

describe.skipIf(baseUrl === undefined)('authentication and workspaces', () => {
  beforeAll(async () => {
    if (!baseUrl) throw new Error('Expected a PostgreSQL URL.');
    testDatabase = await createTestDatabase(baseUrl);
    environments = await mkdtemp(join(tmpdir(), 'docmind-api-'));
    const path = join(environments, '.env.test');
    await writeFile(
      path,
      [
        'NODE_ENV=test',
        `DATABASE_URL="${testDatabase.url}"`,
        `JWT_SECRET=${randomBytes(32).toString('hex')}`,
        'JWT_ACCESS_TTL=15m',
        'REFRESH_TTL_DAYS=30',
        'CORS_ORIGIN=http://localhost:3000',
      ].join('\n'),
      { mode: 0o600 },
    );
    testEnv = parseEnv(await readFile(path, 'utf8'));
    testEnv = { ...process.env, ...testEnv };
    app = buildApp({
      env: testEnv,
      logStream: new Writable({
        write(chunk, _encoding, callback) {
          logLines.push(chunk.toString());
          callback();
        },
      }),
    });
    await app.ready();
  }, 30_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      try {
        await testDatabase?.dispose();
      } finally {
        if (environments) {
          await rm(join(environments, '.env.test'), { force: true });
          await rmdir(environments);
        }
      }
    }
  }, 30_000);

  test('registers, logs in, returns a public profile, and creates another workspace', async () => {
    const owner = await account();
    const cookie = owner.response.headers['set-cookie'];
    expect(String(cookie)).toMatch(/HttpOnly/);
    expect(String(cookie)).toMatch(/SameSite=Lax/);
    expect(String(cookie)).toMatch(/Path=\/auth/);
    expect(decodeJwt(owner.token)).toEqual({ sub: owner.user.id, exp: expect.any(Number) });
    expect((await send('GET', '/health')).json()).toMatchObject({
      status: 'ok',
      activity: { written: expect.any(Number) },
    });

    const me = await send('GET', '/auth/me', { token: owner.token });
    expect(me.json()).toMatchObject({
      user: { email: owner.email },
      workspaces: [{ id: owner.workspace.id, role: 'owner' }],
    });
    const extra = await send('POST', '/workspaces', {
      token: owner.token,
      body: { name: 'Another workspace' },
    });
    expect(extra.statusCode).toBe(201);
    expect(extra.json()).toMatchObject({ name: 'Another workspace', role: 'owner' });
    const list = await send('GET', '/workspaces', { token: owner.token });
    expect(list.json()).toMatchObject({
      workspaces: [{ id: owner.workspace.id }, { name: 'Another workspace' }],
    });
    expect(me.headers['x-request-id']).toBeTruthy();
  });

  test('rejects duplicate emails and weak passwords and uses one login error', async () => {
    const user = await register();
    const fields = { name: 'Test User', workspaceName: 'Test Workspace' };
    expect(
      (
        await send('POST', '/auth/register', {
          body: { ...fields, email: user.email.toUpperCase(), password },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await send('POST', '/auth/register', {
          body: { ...fields, email: 'weak@example.test', password: '123' },
        })
      ).statusCode,
    ).toBe(400);

    const wrong = await send('POST', '/auth/login', {
      body: { email: user.email, password: 'incorrect' },
    });
    const unknown = await send('POST', '/auth/login', {
      body: { email: `${randomUUID()}@example.test`, password: 'incorrect' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    for (const response of [wrong, unknown]) {
      expect(response.json()).toEqual({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid credentials',
          requestId: response.headers['x-request-id'],
        },
      });
    }
  });

  test('rejects missing, expired, and tampered access tokens', async () => {
    const user = await account();
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.user.id)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 5)
      .sign(new TextEncoder().encode(testEnv.JWT_SECRET));
    const [header, body, signature] = user.token.split('.');
    const first = signature?.[0] === 'A' ? 'B' : 'A';
    for (const token of [undefined, expired, `${header}.${body}.${first}${signature?.slice(1)}`]) {
      const response = await send('GET', '/auth/me', { token });
      expect(response.statusCode).toBe(401);
    }
  });

  test('rotates refresh tokens and revokes every active session when an old token is reused', async () => {
    const user = await account();
    const another = await login(user.email);
    const rotated = await send('POST', '/auth/refresh', { cookie: user.cookie });
    expect(rotated.statusCode).toBe(200);
    const next = refreshCookie(rotated);
    expect(next).not.toBe(user.cookie);
    const newest = await send('POST', '/auth/refresh', { cookie: next });
    expect(newest.statusCode).toBe(200);

    expect((await send('POST', '/auth/refresh', { cookie: user.cookie })).statusCode).toBe(401);
    expect(
      (await send('POST', '/auth/refresh', { cookie: refreshCookie(newest) })).statusCode,
    ).toBe(401);
    expect((await send('POST', '/auth/refresh', { cookie: another.cookie })).statusCode).toBe(401);
  });

  test('clears and revokes the current refresh cookie on logout', async () => {
    const owner = await account();
    const response = await send('POST', '/auth/logout', { cookie: owner.cookie });
    expect(response.statusCode).toBe(204);
    expect(String(response.headers['set-cookie'])).toMatch(/docmind_refresh=;/);
    expect((await send('POST', '/auth/refresh', { cookie: owner.cookie })).statusCode).toBe(401);
  });

  test('returns 404 when another user targets a workspace or its members', async () => {
    const owner = await account();
    const outsider = await account();
    const token = outsider.token;
    const path = `/workspaces/${owner.workspace.id}`;
    const options = { token };
    for (const response of await Promise.all([
      send('GET', path, options),
      send('PATCH', path, { token, body: { name: 'Changed' } }),
      send('DELETE', path, { token, body: { confirmName: owner.workspace.name } }),
      send('GET', `${path}/members`, options),
      send('POST', `${path}/members`, { token, body: { email: outsider.email, role: 'member' } }),
      send('PATCH', `${path}/members/${owner.user.id}`, { token, body: { role: 'member' } }),
      send('DELETE', `${path}/members/${owner.user.id}`, options),
    ])) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Workspace not found.',
          requestId: response.headers['x-request-id'],
        },
      });
    }
    expect((await send('GET', '/workspaces', options)).json()).toMatchObject({
      workspaces: [{ id: outsider.workspace.id }],
    });
  });

  test('enforces the workspace role matrix and requires the correct delete confirmation', async () => {
    const owner = await account();
    const admin = await account();
    const member = await account();
    const extra = await register();
    const path = `/workspaces/${owner.workspace.id}`;
    const members = memberPath(owner.workspace.id);
    for (const [email, role] of [
      [admin.email, 'admin'],
      [member.email, 'member'],
    ]) {
      expect(
        (await send('POST', members, { token: owner.token, body: { email, role } })).statusCode,
      ).toBe(201);
    }

    expect((await send('GET', members, { token: member.token })).statusCode).toBe(200);
    expect(
      (await send('PATCH', path, { token: member.token, body: { name: 'Denied' } })).statusCode,
    ).toBe(403);
    expect(
      (
        await send('POST', members, {
          token: member.token,
          body: { email: extra.email, role: 'member' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await send('DELETE', `${members}/${admin.user.id}`, { token: member.token })).statusCode,
    ).toBe(403);

    expect(
      (await send('PATCH', path, { token: admin.token, body: { name: 'Renamed' } })).statusCode,
    ).toBe(200);
    expect(
      (
        await send('POST', members, {
          token: admin.token,
          body: { email: extra.email, role: 'owner' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await send('POST', members, {
          token: admin.token,
          body: { email: 'missing@example.test', role: 'member' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await send('POST', members, {
          token: admin.token,
          body: { email: extra.email, role: 'member' },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await send('PATCH', `${members}/${extra.user.id}`, {
          token: admin.token,
          body: { role: 'admin' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await send('DELETE', `${members}/${owner.user.id}`, { token: admin.token })).statusCode,
    ).toBe(403);
    expect(
      (await send('DELETE', `${members}/${extra.user.id}`, { token: admin.token })).statusCode,
    ).toBe(204);
    expect(
      (await send('DELETE', path, { token: admin.token, body: { confirmName: 'Renamed' } }))
        .statusCode,
    ).toBe(403);

    expect(
      (await send('DELETE', `${members}/${member.user.id}`, { token: member.token })).statusCode,
    ).toBe(204);
    expect(
      (
        await send('PATCH', `${members}/${admin.user.id}`, {
          token: owner.token,
          body: { role: 'member' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await send('DELETE', path, { token: owner.token, body: { confirmName: 'Test Workspace' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await send('DELETE', path, { token: owner.token, body: { confirmName: 'Renamed' } }))
        .statusCode,
    ).toBe(204);
  }, 15_000);

  test('keeps an owner even when two owners try to leave at the same time', async () => {
    const owner = await account();
    const second = await account();
    const members = memberPath(owner.workspace.id);
    const own = `${members}/${owner.user.id}`;
    const ownerToken = owner.token;
    expect(
      (await send('PATCH', own, { token: ownerToken, body: { role: 'member' } })).statusCode,
    ).toBe(409);
    expect((await send('DELETE', own, { token: ownerToken })).statusCode).toBe(409);
    expect(
      (
        await send('POST', members, {
          token: ownerToken,
          body: { email: second.email, role: 'owner' },
        })
      ).statusCode,
    ).toBe(201);
    const leaves = await Promise.all([
      send('DELETE', own, { token: ownerToken }),
      send('DELETE', `${members}/${second.user.id}`, { token: second.token }),
    ]);
    expect(leaves.map(({ statusCode }) => statusCode).sort()).toEqual([204, 409]);
    const remaining = leaves[0]?.statusCode === 409 ? owner : second;
    expect((await send('GET', members, { token: remaining.token })).json()).toMatchObject({
      members: [{ userId: remaining.user.id, role: 'owner' }],
    });
  });

  test('rate limits login and keeps secrets out of general responses and logs', async () => {
    const user = await account();
    const loginBody = { email: user.email, password: 'incorrect-password' };
    for (let index = 0; index < 5; index++) {
      expect(
        (await send('POST', '/auth/login', { body: loginBody, ip: '127.0.0.250' })).statusCode,
      ).toBe(401);
    }
    const limited = await send('POST', '/auth/login', { body: loginBody, ip: '127.0.0.250' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });

    const me = await send('GET', '/auth/me', { token: user.token, cookie: user.cookie });
    expect(Object.keys(user.response.json())).toEqual(['accessToken']);
    const logs = logLines.join('');
    for (const secret of [
      password,
      'incorrect-password',
      '$argon2id$',
      user.token,
      user.cookie.split('=')[1],
    ]) {
      if (!secret) throw new Error('Expected an authentication fixture value.');
      expect(logs).not.toContain(secret);
      expect(me.payload).not.toContain(secret);
    }
    expect(logs).toContain('request_id');
  }, 15_000);

  test('checks sessions without rotating them and clears a leftover cookie after account removal', async () => {
    const owner = await account();
    for (let attempt = 0; attempt < 2; attempt++) {
      const active = await send('GET', '/auth/session', { cookie: owner.cookie });
      expect(active.statusCode).toBe(204);
      expect(active.headers['set-cookie']).toBeUndefined();
      expect(active.headers['cache-control']).toBe('no-store');
      expect(active.body).toBe('');
    }
    const wrongOrigin = { origin: 'http://localhost:3001' };
    const forbidden = await send('GET', '/auth/session', { ...wrongOrigin, cookie: owner.cookie });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('AUTH_ORIGIN_MISMATCH');
    expect(forbidden.headers['set-cookie']).toBeUndefined();

    const rotated = await send('POST', '/auth/refresh', { cookie: owner.cookie });
    expect(rotated.statusCode).toBe(200);
    const currentCookie = refreshCookie(rotated);
    expect((await send('GET', '/auth/session', { cookie: owner.cookie })).statusCode).toBe(401);
    expect((await send('GET', '/auth/session', { cookie: currentCookie })).statusCode).toBe(204);

    await testDatabase!.clearAccount(owner.user.id, owner.workspace.id);
    const stale = await send('GET', '/auth/session', { ...wrongOrigin, cookie: currentCookie });
    expect(stale.statusCode).toBe(401);
    expect(refreshCookie(stale)).toBe('docmind_refresh=');
  });

  test('restricts CORS and denies refresh requests from an untrusted origin', async () => {
    const user = await account();
    const trusted = await send('GET', '/health', { origin: 'http://localhost:3000' });
    const foreign = await send('GET', '/health', { origin: 'http://foreign.test' });
    expect(trusted.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    expect(
      (await send('POST', '/auth/refresh', { cookie: user.cookie, origin: 'http://foreign.test' }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await send('POST', '/auth/refresh', {
          cookie: user.cookie,
          origin: 'http://localhost:3000',
        })
      ).statusCode,
    ).toBe(200);
  });
});
