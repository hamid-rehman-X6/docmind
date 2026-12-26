import { and, asc, eq, getTableColumns } from 'drizzle-orm';
import type { Database } from '../client.ts';
import {
  memberships,
  users,
  workspaces,
  type Membership,
  type Workspace,
} from '../schema/index.ts';
import { workspaceInsertSchema } from '../validation.ts';
import { getMembership, getPublicUser } from './accounts.ts';
import { inserted, type Transaction } from './common.ts';

export type WorkspaceAudit = (tx: Transaction, targetLabel: string) => Promise<void>;
export type WorkspaceRole = Membership['role'];
const levels: Record<WorkspaceRole, number> = { member: 0, admin: 1, owner: 2 };
export function hasWorkspaceRole(role: WorkspaceRole, minimum: WorkspaceRole) {
  return levels[role] >= levels[minimum];
}

type WorkspaceErrorCode =
  | 'WORKSPACE_NOT_FOUND'
  | 'USER_NOT_FOUND'
  | 'MEMBER_NOT_FOUND'
  | 'FORBIDDEN'
  | 'NAME_MISMATCH'
  | 'LAST_OWNER'
  | 'DUPLICATE_MEMBER';

export class WorkspaceMutationError extends Error {
  readonly code: WorkspaceErrorCode;
  constructor(code: WorkspaceErrorCode) {
    super(code);
    this.code = code;
  }
}

const newWorkspace = workspaceInsertSchema.pick({ name: true, slug: true });

export function createWorkspaceForUser(
  db: Database,
  userId: string,
  input: { name: string; slug: string },
) {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('key share');
    if (!user) throw new WorkspaceMutationError('USER_NOT_FOUND');
    const [row] = await tx.insert(workspaces).values(newWorkspace.parse(input)).returning();
    const workspace = inserted(row);
    const role = 'owner';
    await tx.insert(memberships).values({ userId, workspaceId: workspace.id, role });
    return { ...workspace, role } as const;
  });
}

export function listUserWorkspaces(db: Database, userId: string) {
  // The user's memberships authorize this cross-workspace listing.
  return db
    .select({ ...getTableColumns(workspaces), role: memberships.role })
    .from(memberships)
    .innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id))
    .where(eq(memberships.userId, userId))
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id));
}

export async function getWorkspace(db: Database, workspaceId: string) {
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  return workspace;
}

export function listWorkspaceMembers(db: Database, workspaceId: string) {
  return db
    .select({ userId: users.id, email: users.email, name: users.name, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .where(eq(memberships.workspaceId, workspaceId))
    .orderBy(asc(users.email));
}

function requireRole(role: WorkspaceRole, minimum: WorkspaceRole) {
  if (!hasWorkspaceRole(role, minimum)) throw new WorkspaceMutationError('FORBIDDEN');
}

function mutateWorkspace<T>(
  db: Database,
  workspaceId: string,
  actorId: string,
  mutate: (tx: Transaction, workspace: Workspace, role: WorkspaceRole) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    // Serialize role changes and verify the actor's current permissions under the same lock.
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('update');
    const actor = workspace && (await getMembership(tx, actorId, workspaceId));
    if (!workspace || !actor) throw new WorkspaceMutationError('WORKSPACE_NOT_FOUND');
    return mutate(tx, workspace, actor.role);
  });
}

export function renameWorkspace(db: Database, workspaceId: string, actorId: string, name: string) {
  return mutateWorkspace(db, workspaceId, actorId, async (tx, _, role) => {
    requireRole(role, 'admin');
    const [row] = await tx
      .update(workspaces)
      .set({ name })
      .where(eq(workspaces.id, workspaceId))
      .returning();
    return { ...inserted(row), role };
  });
}

export function deleteWorkspace(
  db: Database,
  workspaceId: string,
  actorId: string,
  confirmName: string,
  audit?: WorkspaceAudit,
) {
  return mutateWorkspace(db, workspaceId, actorId, async (tx, workspace, role) => {
    requireRole(role, 'owner');
    if (workspace.name !== confirmName) throw new WorkspaceMutationError('NAME_MISMATCH');
    await audit?.(tx, workspace.name);
    await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
  });
}

export function addWorkspaceMember(
  db: Database,
  workspaceId: string,
  actorId: string,
  email: string,
  role: WorkspaceRole,
) {
  return mutateWorkspace(db, workspaceId, actorId, async (tx, _, actorRole) => {
    requireRole(actorRole, role === 'owner' ? 'owner' : 'admin');
    const [user] = await tx
      .select({ userId: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.email, email))
      .for('key share');
    if (!user) throw new WorkspaceMutationError('USER_NOT_FOUND');
    const [row] = await tx
      .insert(memberships)
      .values({ workspaceId, userId: user.userId, role })
      .onConflictDoNothing({ target: [memberships.userId, memberships.workspaceId] })
      .returning({ id: memberships.id });
    if (!row) throw new WorkspaceMutationError('DUPLICATE_MEMBER');
    return { ...user, role };
  });
}

async function assertAnotherOwner(tx: Transaction, workspaceId: string, member: Membership) {
  if (member.role !== 'owner') return;
  const count = await tx.$count(
    memberships,
    and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner')),
  );
  if (count <= 1) throw new WorkspaceMutationError('LAST_OWNER');
}

export function changeWorkspaceMemberRole(
  db: Database,
  workspaceId: string,
  actorId: string,
  memberId: string,
  role: WorkspaceRole,
  audit?: WorkspaceAudit,
) {
  return mutateWorkspace(db, workspaceId, actorId, async (tx, _, actorRole) => {
    requireRole(actorRole, 'owner');
    const member = await getMembership(tx, memberId, workspaceId);
    if (!member) throw new WorkspaceMutationError('MEMBER_NOT_FOUND');
    if (role !== 'owner') await assertAnotherOwner(tx, workspaceId, member);
    const [row] = await tx
      .update(memberships)
      .set({ role })
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, memberId)))
      .returning({ userId: memberships.userId, role: memberships.role });
    const result = inserted(row);
    if (audit) await audit(tx, (await getPublicUser(tx, memberId))?.name ?? 'a member');
    return result;
  });
}

export function removeWorkspaceMember(
  db: Database,
  workspaceId: string,
  actorId: string,
  memberId: string,
  audit?: WorkspaceAudit,
) {
  return mutateWorkspace(db, workspaceId, actorId, async (tx, _, actorRole) => {
    if (actorId !== memberId) requireRole(actorRole, 'admin');
    const member = await getMembership(tx, memberId, workspaceId);
    if (!member) throw new WorkspaceMutationError('MEMBER_NOT_FOUND');
    if (member.role === 'owner') requireRole(actorRole, 'owner');
    await assertAnotherOwner(tx, workspaceId, member);
    if (audit) await audit(tx, (await getPublicUser(tx, memberId))?.name ?? 'a member');
    await tx
      .delete(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, memberId)));
  });
}
