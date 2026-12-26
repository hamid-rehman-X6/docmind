import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  activityEvents,
  createUserWithWorkspace,
  deleteWorkspace,
  getActivityEvent,
  getActivitySummary,
  insertActivityEvent,
  listActivityEvents,
  pruneActivity,
  workspaces,
  type ActivityViewer,
  type NewActivity,
} from '../src/index.ts';
import { createTestDatabase, getOptionalDatabaseUrl } from '../src/testing.ts';

const url = getOptionalDatabaseUrl();
describe.skipIf(!url)('workspace activity storage', () => {
  let fixture: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    fixture = await createTestDatabase(url!);
  }, 30000);
  afterAll(async () => {
    await fixture?.dispose();
  }, 30000);
  const identity = () => randomUUID();
  async function tenant() {
    const key = identity();
    return createUserWithWorkspace(fixture.db, {
      user: { name: 'Reader', email: key + '@example.test', passwordHash: 'test-hash' },
      workspace: { name: 'Test workspace', slug: key },
    });
  }
  const viewer = (id: string, admin = true): ActivityViewer => ({
    userId: id,
    administrative: admin,
    ownActions: ['chat.message.answered'],
    workspaceActions: ['ingestion.indexed'],
  });
  const data: NewActivity = {
    category: 'ingestion',
    action: 'ingestion.indexed',
    severity: 'info',
    outcome: 'success',
    actorType: 'worker',
    actorLabel: 'Worker',
    summary: 'Handbook was indexed.',
    targetLabel: 'Handbook',
    requestId: 'internal-reference',
    details: { chunks: 2 },
  };

  test('dedupes, searches, paginates identical timestamps and isolates workspaces and member projections', async () => {
    const { workspace, user } = await tenant(),
      other = await tenant();
    const at = new Date().toISOString();
    const first = (await insertActivityEvent(fixture.db, workspace.id, {
      ...data,
      occurredAt: at,
      dedupeKey: 'first',
    }))!;
    expect(
      await insertActivityEvent(fixture.db, workspace.id, {
        ...data,
        occurredAt: at,
        dedupeKey: 'first',
      }),
    ).toBeUndefined();
    const second = (await insertActivityEvent(fixture.db, workspace.id, {
      ...data,
      occurredAt: at,
      dedupeKey: 'second',
    }))!;
    await insertActivityEvent(fixture.db, workspace.id, {
      ...data,
      action: 'auth.login.failed',
      category: 'auth',
      outcome: 'failure',
      severity: 'warning',
      ipAddress: '127.0.0.1',
      actorUserId: user.id,
    });
    await insertActivityEvent(fixture.db, workspace.id, {
      ...data,
      action: 'chat.message.answered',
      category: 'chat',
      actorUserId: other.user.id,
    });

    const admin = viewer(user.id);
    const page = await listActivityEvents(fixture.db, workspace.id, admin, {
      q: 'handbook',
      category: ['ingestion'],
      limit: 1,
    });
    expect(page.map((row) => row.id)).toEqual([second.id]);
    const cursor = { at: page[0]!.occurredAt, id: second.id };
    const older = await listActivityEvents(fixture.db, workspace.id, admin, {
      cursor,
      category: ['ingestion'],
      limit: 10,
    });
    expect(older.map((row) => row.id)).toEqual([first.id]);
    const tail = await listActivityEvents(fixture.db, workspace.id, admin, {
      after: { at: older[0]!.occurredAt, id: first.id },
      category: ['ingestion'],
      limit: 10,
    });
    expect(tail.map((row) => row.id)).toEqual([second.id]);
    expect(
      await getActivityEvent(fixture.db, other.workspace.id, viewer(other.user.id), first.id),
    ).toBeUndefined();
    const member = await listActivityEvents(fixture.db, workspace.id, viewer(user.id, false), {
      limit: 10,
    });
    expect(member).toHaveLength(2);
    expect(member[0]).not.toHaveProperty('requestId');
    expect(member[0]).not.toHaveProperty('details');
    expect(member[0]).not.toHaveProperty('ipAddress');
    expect(
      (
        await getActivitySummary(
          fixture.db,
          workspace.id,
          admin,
          '2000-01-01T00:00:00Z',
          '2099-01-01T00:00:00Z',
        )
      ).indexed,
    ).toBe(2);
  });
  test('enforces append-only writes, rolls back audited changes and expires only eligible rows', async () => {
    const { workspace, user } = await tenant();
    const at = new Date(Date.now() - 120 * 86400000).toISOString();
    const row = (await insertActivityEvent(fixture.db, workspace.id, { ...data, occurredAt: at }))!;
    await insertActivityEvent(fixture.db, workspace.id, {
      ...data,
      occurredAt: at,
      severity: 'critical',
    });
    await insertActivityEvent(fixture.db, workspace.id, {
      ...data,
      occurredAt: at,
      category: 'security',
    });
    await expect(
      fixture.db
        .update(activityEvents)
        .set({ summary: 'Updated' })
        .where(eq(activityEvents.id, row.id)),
    ).rejects.toThrow();
    await expect(
      fixture.db.delete(activityEvents).where(eq(activityEvents.id, row.id)),
    ).rejects.toThrow();
    await expect(
      deleteWorkspace(fixture.db, workspace.id, user.id, workspace.name, async (tx) => {
        await insertActivityEvent(tx, workspace.id, { ...data, summary: '<html>' });
      }),
    ).rejects.toThrow();
    expect(await fixture.db.$count(workspaces, eq(workspaces.id, workspace.id))).toBe(1);
    expect(await pruneActivity(fixture.db, workspace.id, 90)).toBe(1);
    expect(await pruneActivity(fixture.db, workspace.id, 90)).toBe(0);
    expect(
      await fixture.db.$count(activityEvents, eq(activityEvents.workspaceId, workspace.id)),
    ).toBe(2);
    await deleteWorkspace(fixture.db, workspace.id, user.id, workspace.name);
    expect(
      await fixture.db.$count(activityEvents, eq(activityEvents.workspaceId, workspace.id)),
    ).toBe(0);
  });
});
