import fs from 'node:fs';

const OAUTH_NAMES = [
  'SUPABASE_OAUTH_CLIENT_ID', 'SUPABASE_OAUTH_CLIENT_SECRET',
  'BUMP_LOCAL_SUPABASE_OAUTH_CLIENT_ID', 'BUMP_LOCAL_SUPABASE_OAUTH_CLIENT_SECRET',
  'NEXT_PUBLIC_SUPABASE_OAUTH_CLIENT_ID', 'NEXT_PUBLIC_SUPABASE_OAUTH_CLIENT_SECRET',
];

/** Empty values also prevent dotenv/Next from restoring inherited credentials. */
export function withoutSupabaseOAuthCredentials(environment) {
  const safe = { ...environment };
  for (const name of OAUTH_NAMES) safe[name] = '';
  return safe;
}

function credentials(value) {
  const valid = name => typeof value?.[name] === 'string' && value[name].trim().length > 0 && value[name].length <= 8192 && !/[\u0000\r\n]/.test(value[name]);
  if (!valid('clientId') || !valid('clientSecret')) {
    throw new Error('The local Supabase OAuth file must contain nonempty clientId and clientSecret strings.');
  }
  return { clientId: value.clientId.trim(), clientSecret: value.clientSecret.trim() };
}

/** Optional local-only input. It is never merged into the shared .local/env. */
export function readLocalSupabaseOAuthCredentials(filename) {
  if (!fs.existsSync(filename)) return null;
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('The local Supabase OAuth credentials must be a regular private file.');
  if (stat.size > 20_000) throw new Error('The local Supabase OAuth credential file is too large.');
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    throw new Error('Run chmod 600 .local/supabase-oauth.json before enabling local Supabase OAuth.');
  }
  let value;
  try { value = JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch { throw new Error('The local Supabase OAuth credential file must contain valid JSON.'); }
  return credentials(value);
}

/** Only the credential-broker child receives OAuth management credentials. */
export function localProcessEnvironment(environment, role, oauth = null) {
  const safe = withoutSupabaseOAuthCredentials(environment);
  if (role !== 'broker' || !oauth) return safe;
  const selected = credentials(oauth);
  return { ...safe, SUPABASE_OAUTH_CLIENT_ID: selected.clientId, SUPABASE_OAUTH_CLIENT_SECRET: selected.clientSecret };
}
