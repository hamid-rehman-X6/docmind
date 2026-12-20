import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import type { ApiConfig } from '../config.ts';

const userId = z.uuid();

export function createAccessTokens(config: ApiConfig) {
  const key = new TextEncoder().encode(config.JWT_SECRET);
  const algorithm = 'HS256';

  return {
    sign(userId: string) {
      const expires = Math.floor(Date.now() / 1000) + config.JWT_ACCESS_TTL;
      return new SignJWT({})
        .setProtectedHeader({ alg: algorithm, typ: 'JWT' })
        .setSubject(userId)
        .setExpirationTime(expires)
        .sign(key);
    },
    async verify(token: string) {
      const { payload } = await jwtVerify(token, key, {
        algorithms: [algorithm],
        typ: 'JWT',
        requiredClaims: ['sub', 'exp'],
      });
      return userId.parse(payload.sub);
    },
  };
}

export type AccessTokens = ReturnType<typeof createAccessTokens>;
