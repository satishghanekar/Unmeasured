/**
 * Supabase JWT verification against the project's JWKS (SPEC §7). Supabase signs
 * user access tokens with asymmetric keys (ES256/RS256) published at
 *   ${SUPABASE_URL}/auth/v1/.well-known/jwks.json
 * The key set is cached per isolate by jose (with cooldown on unknown `kid`s), so
 * verification is local after the first request.
 */
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface AuthedUser {
  id: string;
  email: string | null;
  /** Supabase role claim; always 'authenticated' for signed-in users. */
  role: string;
}

export class AuthError extends Error {}

const jwksCache = new Map<string, JWTVerifyGetKey>();

export function remoteJwks(url: string): JWTVerifyGetKey {
  let ks = jwksCache.get(url);
  if (!ks) {
    ks = createRemoteJWKSet(new URL(url), { cacheMaxAge: 10 * 60_000, cooldownDuration: 30_000 });
    jwksCache.set(url, ks);
  }
  return ks;
}

export function bearerToken(req: Request): string | null {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m?.[1]?.trim() || null;
}

export async function verifySupabaseJwt(token: string, getKey: JWTVerifyGetKey, supabaseUrl: string): Promise<AuthedUser> {
  try {
    const { payload } = await jwtVerify(token, getKey, {
      issuer: `${supabaseUrl.replace(/\/$/, '')}/auth/v1`,
      audience: 'authenticated',
      algorithms: ['ES256', 'RS256', 'EdDSA'],
      clockTolerance: 30,
    });
    if (typeof payload.sub !== 'string' || payload.role !== 'authenticated') throw new AuthError('Not a signed-in user token');
    return { id: payload.sub, email: typeof payload.email === 'string' ? payload.email : null, role: payload.role };
  } catch (e) {
    if (e instanceof AuthError) throw e;
    if (e instanceof errors.JWTExpired) throw new AuthError('Session expired, sign in again');
    throw new AuthError('Invalid session token');
  }
}
