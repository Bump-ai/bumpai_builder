import { createPublicKey } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { emailAddress } from './accounts.js';
import { platformOrigin } from './policy.js';
export type ExtraProvider = 'apple' | 'microsoft';
const keyCache = new Map<string, { expires: number; keys: any[] }>();
export const socialCallback = (provider: ExtraProvider) => `${platformOrigin()}/api/app-auth/${provider}/callback`;
export function providerClientId(provider: ExtraProvider) { return provider === 'apple' ? process.env.APP_AUTH_APPLE_CLIENT_ID! : process.env.APP_AUTH_MICROSOFT_CLIENT_ID!; }
export function providerClientSecret(provider: ExtraProvider) {
  if (provider === 'microsoft') return process.env.APP_AUTH_MICROSOFT_CLIENT_SECRET!;
  return jwt.sign({}, process.env.APP_AUTH_APPLE_PRIVATE_KEY!.replace(/\\n/g, '\n'), { algorithm: 'ES256', keyid: process.env.APP_AUTH_APPLE_KEY_ID!, issuer: process.env.APP_AUTH_APPLE_TEAM_ID!, subject: providerClientId(provider), audience: 'https://appleid.apple.com', expiresIn: 300 });
}
export async function verifyProviderIdentity(provider: ExtraProvider, token: unknown, nonce: string) {
  if (typeof token !== 'string' || token.length > 16_384) throw new Error('Invalid provider response.');
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded.payload !== 'object' || decoded.header.alg !== 'RS256' || typeof decoded.header.kid !== 'string') throw new Error('Invalid provider identity.');
  const tenant = decoded.payload.tid;
  if (provider === 'microsoft' && (typeof tenant !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(tenant))) throw new Error('Invalid Microsoft tenant.');
  const issuer = provider === 'apple' ? 'https://appleid.apple.com' : `https://login.microsoftonline.com/${tenant}/v2.0`;
  const endpoint = provider === 'apple' ? 'https://appleid.apple.com/auth/keys' : 'https://login.microsoftonline.com/common/discovery/v2.0/keys';
  let cache = keyCache.get(provider);
  if (!cache || cache.expires < Date.now() || !cache.keys.some(key=>key.kid===decoded.header.kid)) {
    const response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok || Number(response.headers.get('content-length') || 0) > 131072) throw new Error('Provider keys are unavailable.');
    const contents = await response.text(); if (contents.length > 131072) throw new Error('Invalid provider keys.');
    const keys = JSON.parse(contents).keys;
    if (!Array.isArray(keys) || keys.length > 100) throw new Error('Invalid provider keys.');
    cache = { keys, expires: Date.now()+300000 }; keyCache.set(provider, cache);
  }
  const key = cache.keys.find(key=>key.kid===decoded.header.kid && key.kty==='RSA' && (!key.use || key.use==='sig'));
  if (!key) throw new Error('Provider signing key not found.');
  if (provider === 'microsoft' && key.issuer !== issuer && key.issuer !== 'https://login.microsoftonline.com/{tenantid}/v2.0') throw new Error('Microsoft signing key issuer mismatch.');
  const claims = jwt.verify(token, createPublicKey({ key, format: 'jwk' }), { algorithms: ['RS256'], audience: providerClientId(provider), issuer, clockTolerance: 30, maxAge: '15m' });
  if (typeof claims !== 'object' || claims.nonce !== nonce || typeof claims.sub !== 'string' || claims.sub.length > 256) throw new Error('Provider identity validation failed.');
  const email = claims.email || (provider === 'microsoft' ? claims.preferred_username : undefined);
  if (provider === 'apple' && ![true,'true'].includes(claims.email_verified)) throw new Error('Apple must provide a verified email address.');
  return { subject: provider === 'microsoft' ? `${tenant}:${claims.sub}` : claims.sub, email: emailAddress(email), name: typeof claims.name === 'string' ? claims.name.slice(0,200) : '', emailVerified: provider === 'apple' };
}
