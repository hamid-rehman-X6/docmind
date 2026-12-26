import { createHash, randomBytes } from 'node:crypto';
import {
  createRefreshToken,
  createUserWithWorkspace,
  getPublicUser,
  getUserByEmail,
  hasActiveRefreshToken,
  isDuplicateUserEmail,
  listUserWorkspaces,
  revokeRefreshToken,
  rotateRefreshToken,
  type Database,
} from '@docmind/db';
import { argon2id, hash, verify } from 'argon2';
import type { z } from 'zod';
import { Conflict, Unauthorized } from '../../errors.ts';
import type { AccessTokens } from '../../security/access.ts';
import { workspaceSlug } from '../workspaces/slug.ts';
import type { loginSchema, registerSchema } from './schemas.ts';

type LoginEvent = (userId: string, success: boolean) => void;
type RefreshMetadata = { userAgent: string | null; ip: string };

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function validRefreshToken(token: string | undefined): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
}

export async function createAuthService(
  db: Database,
  access: AccessTokens,
  refreshTtlSeconds: number,
) {
  const dummyHash = await hash(randomBytes(32), { type: argon2id });

  function newRefreshToken(metadata: RefreshMetadata) {
    const token = randomBytes(32).toString('base64url');
    return {
      token,
      row: {
        ...metadata,
        tokenHash: tokenHash(token),
        expiresAt: new Date(Date.now() + refreshTtlSeconds * 1000),
      },
    };
  }

  async function register(input: z.output<typeof registerSchema>) {
    const passwordHash = await hash(input.password, { type: argon2id });
    try {
      const result = await createUserWithWorkspace(db, {
        user: { email: input.email, name: input.name, passwordHash },
        workspace: { name: input.workspaceName, slug: workspaceSlug(input.workspaceName) },
      });
      return {
        user: result.user,
        workspace: { ...result.workspace, role: result.membership.role },
      };
    } catch (error) {
      if (isDuplicateUserEmail(error)) throw new Conflict('Could not register with these details.');
      throw error;
    }
  }

  async function login(
    input: z.output<typeof loginSchema>,
    metadata: RefreshMetadata,
    onLogin?: LoginEvent,
  ) {
    const user = await getUserByEmail(db, input.email);
    const usableHash = user?.passwordHash.startsWith('$argon2id$') ? user.passwordHash : undefined;
    const matches = await verify(usableHash ?? dummyHash, input.password).catch(async () => {
      await verify(dummyHash, input.password);
      return false;
    });
    if (!user || !usableHash || !matches) {
      if (user) onLogin?.(user.id, false);
      throw new Unauthorized('Invalid credentials');
    }

    const refresh = newRefreshToken(metadata);
    if (!(await createRefreshToken(db, user.id, refresh.row)))
      throw new Unauthorized('Invalid credentials');
    onLogin?.(user.id, true);
    return { accessToken: await access.sign(user.id), refreshToken: refresh.token };
  }

  async function verifySession(token: string | undefined) {
    if (!validRefreshToken(token) || !(await hasActiveRefreshToken(db, tokenHash(token))))
      throw new Unauthorized('Sign in again to continue.');
  }

  async function refresh(
    token: string | undefined,
    metadata: RefreshMetadata,
    onReuse?: (userId: string) => void,
  ) {
    if (!validRefreshToken(token)) throw new Unauthorized('Invalid refresh token.');

    const replacement = newRefreshToken(metadata);
    const result = await rotateRefreshToken(db, tokenHash(token), replacement.row, onReuse);
    if (result.status !== 'rotated') throw new Unauthorized('Invalid refresh token.');
    return { accessToken: await access.sign(result.userId), refreshToken: replacement.token };
  }

  async function logout(token: string | undefined) {
    if (validRefreshToken(token)) return revokeRefreshToken(db, tokenHash(token));
  }

  async function me(userId: string) {
    const user = await getPublicUser(db, userId);
    if (!user) throw new Unauthorized();
    return { user, workspaces: await listUserWorkspaces(db, userId) };
  }

  return { register, login, verifySession, refresh, logout, me };
}
