import { createHmac } from 'node:crypto';
export class AppDatabaseError extends Error {
  constructor(message: string, public code = 'APP_DATABASE_ERROR', public statusCode = 400) { super(message); }
}
export function databaseConfigured(): boolean { return Boolean(process.env.BUMP_DATABASE_ADMIN_URL && process.env.BUMP_DATABASE_ROLE_SECRET); }
export function databaseConfig() {
  if (!databaseConfigured()) throw new AppDatabaseError('Bump AI Database is not configured for this environment.', 'APP_DATABASE_UNAVAILABLE', 503);
  const url = new URL(process.env.BUMP_DATABASE_ADMIN_URL!);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Bump Database requires PostgreSQL.');
  const local = process.env.BUMP_LOCAL_MODE === 'true';
  const environment = local ? 'local' : process.env.BUMPAI_ENVIRONMENT;
  if (!['local', 'dev', 'prod'].includes(environment || '')) throw new Error('Select an explicit Bump Database environment.');
  if (local && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Local Bump Database must use loopback.');
  if (!local && process.env.BUMP_DATABASE_ENVIRONMENT !== environment) throw new Error('Bump Database environment mismatch.');
  const namespace = process.env.BUMP_DATABASE_NAMESPACE || `bump_${environment}`;
  if (!/^[a-z][a-z0-9_]{0,15}$/.test(namespace)) throw new Error('Invalid database namespace.');
  if (process.env.BUMP_DATABASE_ROLE_SECRET!.length < 32) throw new Error('Bump Database role key must contain at least 32 characters.');
  return { url, namespace, environment: environment!, region: process.env.BUMP_DATABASE_REGION || (local ? 'Local' : 'us-central1') };
}
export function projectNames(projectId: string) {
  if (!/^[a-f0-9]{24}$/.test(projectId)) throw new AppDatabaseError('Invalid project identity.');
  const { namespace } = databaseConfig();
  const database = `${namespace}_${projectId}`;
  return { database, owner: `${database}_o`, runtime: `${database}_r`, manager: `${database}_m`, auth: `${database}_a` };
}
export const quoteIdentifier = (value: string) => { if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error('Invalid SQL identifier.'); return `"${value}"`; };
export const rolePassword = (role: string) => createHmac('sha256', process.env.BUMP_DATABASE_ROLE_SECRET!).update(`bump-database-role-v1:${role}`).digest('base64url');
export function appIdentifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(value) || /^(pg_|bump_|auth$)/.test(value)) throw new AppDatabaseError('Use a lowercase application name of up to 32 letters, digits or underscores.');
  return value;
}
