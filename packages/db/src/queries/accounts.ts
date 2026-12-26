import { and, eq } from 'drizzle-orm';
import type { Database } from '../client.ts';
import {
  memberships,
  users,
  workspaces,
  type NewUser,
  type NewWorkspace,
} from '../schema/index.ts';
import { userInsertSchema, workspaceInsertSchema } from '../validation.ts';
import { inserted } from './common.ts';

export type CreateUserWithWorkspaceInput = {
  user: Pick<NewUser, 'email' | 'name' | 'passwordHash'>;
  workspace: Pick<NewWorkspace, 'name' | 'slug' | 'plan' | 'monthlyTokenQuota'>;
};

const newUser = userInsertSchema.pick({ email: true, name: true, passwordHash: true });
const newWorkspace = workspaceInsertSchema.pick({
  name: true,
  slug: true,
  plan: true,
  monthlyTokenQuota: true,
});

export function createUserWithWorkspace(db: Database, input: CreateUserWithWorkspaceInput) {
  const user = newUser.parse({ ...input.user, email: input.user.email.trim().toLowerCase() });
  const workspace = newWorkspace.parse(input.workspace);

  return db.transaction(async (tx) => {
    const [userRow] = await tx.insert(users).values(user).returning({
      id: users.id,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    });
    const createdUser = inserted(userRow);
    const [workspaceRow] = await tx.insert(workspaces).values(workspace).returning();
    const createdWorkspace = inserted(workspaceRow);
    const [membership] = await tx
      .insert(memberships)
      .values({ userId: createdUser.id, workspaceId: createdWorkspace.id, role: 'owner' })
      .returning();

    return { user: createdUser, workspace: createdWorkspace, membership: inserted(membership) };
  });
}

export async function getMembership(
  db: Pick<Database, 'select'>,
  userId: string,
  workspaceId: string,
) {
  const [membership] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));
  return membership;
}

export async function getUserByEmail(db: Database, email: string) {
  const [user] = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, email));
  return user;
}

export async function getPublicUser(db: Pick<Database, 'select'>, userId: string) {
  const [user] = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.id, userId));
  return user;
}

export function isDuplicateUserEmail(error: unknown) {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    cause.code === '23505' &&
    'constraint_name' in cause &&
    cause.constraint_name === 'users_email_unique'
  );
}
