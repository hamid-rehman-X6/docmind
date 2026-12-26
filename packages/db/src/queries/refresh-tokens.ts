import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../client.ts';
import { refreshTokens, users, type NewRefreshToken } from '../schema/index.ts';
import { refreshTokenInsertSchema } from '../validation.ts';
import { inserted, type Transaction } from './common.ts';

export type RefreshTokenInput = Pick<
  NewRefreshToken,
  'tokenHash' | 'expiresAt' | 'userAgent' | 'ip'
>;
const tokenInput = refreshTokenInsertSchema.pick({
  tokenHash: true,
  expiresAt: true,
  userAgent: true,
  ip: true,
});

export async function hasActiveRefreshToken(db: Database, tokenHash: string) {
  const [row] = await db
    .select({ id: refreshTokens.id })
    .from(refreshTokens)
    .where(
      and(
        eq(refreshTokens.tokenHash, tokenHash),
        isNull(refreshTokens.revokedAt),
        gt(refreshTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function lockUser(tx: Transaction, userId: string) {
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  return user;
}

async function getLockedToken(tx: Transaction, tokenHash: string) {
  const [owner] = await tx
    .select({ userId: refreshTokens.userId })
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash));
  if (!owner || !(await lockUser(tx, owner.userId))) return;

  // Re-read after obtaining the user lock so concurrent rotation sees the latest revocation.
  const [token] = await tx
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash));
  return token;
}

export async function createRefreshToken(db: Database, userId: string, input: RefreshTokenInput) {
  const values = tokenInput.parse(input);
  return db.transaction(async (tx) => {
    if (!(await lockUser(tx, userId))) return false;
    await tx.insert(refreshTokens).values({ ...values, userId });
    return true;
  });
}

type RotationResult =
  | { status: 'rotated'; userId: string }
  | { status: 'invalid' }
  | { status: 'reused'; userId: string };

export function rotateRefreshToken(
  db: Database,
  tokenHash: string,
  replacement: RefreshTokenInput,
  onReuse?: (userId: string) => void,
): Promise<Exclude<RotationResult, { status: 'reused' }> | { status: 'reused' }> {
  const values = tokenInput.parse(replacement);
  const rotation = db.transaction(async (tx): Promise<RotationResult> => {
    const token = await getLockedToken(tx, tokenHash);
    if (!token) return { status: 'invalid' };

    const now = new Date();
    if (token.revokedAt) {
      await tx
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userId, token.userId),
            isNull(refreshTokens.revokedAt),
            gt(refreshTokens.expiresAt, now),
          ),
        );
      return { status: 'reused', userId: token.userId };
    }
    if (token.expiresAt <= now) return { status: 'invalid' };

    const [row] = await tx
      .insert(refreshTokens)
      .values({ ...values, userId: token.userId })
      .returning({ id: refreshTokens.id });
    await tx
      .update(refreshTokens)
      .set({ revokedAt: now, replacedBy: inserted(row).id })
      .where(eq(refreshTokens.id, token.id));
    return { status: 'rotated', userId: token.userId };
  });
  return rotation.then((result) => {
    if (result.status === 'reused') {
      onReuse?.(result.userId);
      return { status: 'reused' } as const;
    }
    return result;
  });
}

export function revokeRefreshToken(db: Database, tokenHash: string) {
  return db.transaction(async (tx) => {
    const token = await getLockedToken(tx, tokenHash);
    if (token && !token.revokedAt) {
      await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(eq(refreshTokens.id, token.id));
    }
    return token?.userId;
  });
}
