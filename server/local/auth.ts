import { createHash, timingSafeEqual } from 'node:crypto';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { parseCookie as parse } from 'cookie';
import { isLocalMode } from './config';

export const LOCAL_SESSION_COOKIE = 'bump_local_session';
export const LOCAL_SESSION_SECONDS = 8 * 60 * 60;
export const LOCAL_ACCESS_SECONDS = 15 * 60;
const ISSUER = 'bump-local-development';

export const LOCAL_USERS = [
  { sub: 'local|owner', email: 'owner@bump.local', name: 'Local Owner', role: 'owner' },
  { sub: 'local|editor', email: 'editor@bump.local', name: 'Local Editor', role: 'editor' },
  { sub: 'local|viewer', email: 'viewer@bump.local', name: 'Local Viewer', role: 'viewer' },
] as const;
export type LocalIdentity = { sub: string; email: string; name: string };

function localSecret(): string {
  if (!isLocalMode() || process.env.NODE_ENV === 'production') throw new Error('Local identity is disabled');
  const secret = process.env.BUMP_LOCAL_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error('BUMP_LOCAL_AUTH_SECRET must contain at least 32 characters');
  return secret;
}

export function authenticateLocalUser(email: unknown, password: unknown): LocalIdentity | null {
  localSecret();
  const user = LOCAL_USERS.find((candidate) => candidate.email === String(email).trim().toLowerCase());
  const expected = createHash('sha256').update('BumpLocal123!').digest();
  const supplied = createHash('sha256').update(typeof password === 'string' ? password : '').digest();
  if (!timingSafeEqual(expected, supplied) || !user) return null;
  return { sub: user.sub, email: user.email, name: user.name };
}

function issue(identity: LocalIdentity, purpose: 'session' | 'access', expiresIn: number): string {
  return jwt.sign({ ...identity, purpose }, localSecret(), {
    algorithm: 'HS256', issuer: ISSUER, audience: `bump-local-${purpose}`, expiresIn,
  });
}

function verify(token: string, purpose: 'session' | 'access'): JwtPayload & LocalIdentity {
  const claims = jwt.verify(token, localSecret(), {
    algorithms: ['HS256'], issuer: ISSUER, audience: `bump-local-${purpose}`,
  });
  if (typeof claims === 'string' || claims.purpose !== purpose ||
      typeof claims.sub !== 'string' || typeof claims.email !== 'string' ||
      typeof claims.name !== 'string' || !LOCAL_USERS.some((user) => user.sub === claims.sub && user.email === claims.email)) {
    throw new Error('Invalid local identity');
  }
  return claims as JwtPayload & LocalIdentity;
}

export function createLocalSession(identity: LocalIdentity): string {
  return issue(identity, 'session', LOCAL_SESSION_SECONDS);
}

export function createLocalAccessToken(identity: LocalIdentity): { token: string; expiresAt: number } {
  const token = issue(identity, 'access', LOCAL_ACCESS_SECONDS);
  return { token, expiresAt: (jwt.decode(token) as JwtPayload).exp! };
}

export function verifyLocalAccessToken(token: string): JwtPayload & LocalIdentity {
  return verify(token, 'access');
}

export function identityFromSessionCookie(cookieHeader?: string | null): LocalIdentity | null {
  if (!isLocalMode() || process.env.NODE_ENV === 'production') return null;
  try {
    const token = parse(cookieHeader || '')[LOCAL_SESSION_COOKIE];
    if (!token) return null;
    const { sub, email, name } = verify(token, 'session');
    return { sub, email, name };
  } catch { return null; }
}

export function getLocalIdentity(req: { headers: { cookie?: string } }): LocalIdentity | null {
  return identityFromSessionCookie(req.headers.cookie);
}

export function safeLocalReturnTo(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') &&
    !/[\\\r\n]/.test(value) ? value : '/dashboard';
}
