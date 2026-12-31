import { createHmac, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import { root, localDirectory, localEnvironment, composeCommand, run, waitFor } from './local-env.mjs';

export const supabaseDirectory = path.join(localDirectory, 'supabase');
export const supabaseEnvironmentPath = path.join(supabaseDirectory, 'env');

function writeEnvironment(filename, values) {
  writePrivateFile(filename, Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n');
}

function writePrivateFile(filename, contents) {
  const temporary = `${filename}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, filename);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function localJwt(role, secret) {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const content = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, iss: 'supabase', iat: now, exp: now + 10 * 365 * 24 * 3600 })}`;
  return `${content}.${createHmac('sha256', secret).update(content).digest('base64url')}`;
}

export function readLocalSupabaseEnvironment() {
  if (!fs.existsSync(supabaseEnvironmentPath)) throw new Error('Run npm run local:supabase before testing local app authentication.');
  return dotenv.parse(fs.readFileSync(supabaseEnvironmentPath));
}

function prepareEnvironment() {
  const local = localEnvironment();
  fs.mkdirSync(supabaseDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(supabaseDirectory, 0o700);
  const saved = fs.existsSync(supabaseEnvironmentPath) ? readLocalSupabaseEnvironment() : {};
  for (const name of ['BUMP_LOCAL_SUPABASE_DB_PASSWORD', 'BUMP_LOCAL_SUPABASE_AUTH_DB_PASSWORD', 'BUMP_LOCAL_SUPABASE_JWT_SECRET', 'BUMP_LOCAL_SUPABASE_REST_DB_PASSWORD']) {
    saved[name] ||= randomBytes(32).toString('hex');
  }
  saved.BUMP_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
  saved.BUMP_LOCAL_SUPABASE_APP_ORIGIN = local.BUMP_LOCAL_APP_ORIGIN;
  saved.BUMP_LOCAL_SUPABASE_CONTENT_PORT = local.BUMP_LOCAL_CONTENT_PORT;
  saved.BUMP_LOCAL_SUPABASE_ANON_KEY ||= localJwt('anon', saved.BUMP_LOCAL_SUPABASE_JWT_SECRET);
  saved.BUMP_LOCAL_SUPABASE_SERVICE_ROLE_KEY ||= localJwt('service_role', saved.BUMP_LOCAL_SUPABASE_JWT_SECRET);
  writeEnvironment(supabaseEnvironmentPath, saved);
  // Only public app configuration enters Bump's local process environment.
  const bumpPath = path.join(localDirectory, 'env');
  const bump = dotenv.parse(fs.readFileSync(bumpPath));
  bump.BUMP_LOCAL_SUPABASE_URL = saved.BUMP_LOCAL_SUPABASE_URL;
  bump.BUMP_LOCAL_SUPABASE_ANON_KEY = saved.BUMP_LOCAL_SUPABASE_ANON_KEY;
  writeEnvironment(bumpPath, bump);
  return saved;
}

async function supabaseCompose(args, saved, environmentPath = supabaseEnvironmentPath) {
  const [command, prefix] = composeCommand();
  await run(command, [...prefix, '--env-file', environmentPath, '-f', 'compose.supabase.local.yaml', ...args], { ...process.env, ...saved });
}

const authSettingNames = ['emailEnabled', 'signupEnabled', 'emailConfirmationRequired'];
const recreateAuth = ['up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '45', 'auth', 'gateway'];

async function configureCompose(args, saved, environmentPath) {
  const execute = promisify(execFile);
  let selected;
  for (const candidate of [['docker', ['compose']], ['docker-compose', []]]) {
    try {
      await execute(candidate[0], [...candidate[1], 'version'], { timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 });
      selected = candidate;
      break;
    } catch { /* Try the other supported Compose installation. */ }
  }
  if (!selected) throw new Error('Docker Compose is unavailable.');
  const [command, prefix] = selected;
  const settings = savedAuthSettings(saved);
  await execute(command, [...prefix, '--env-file', environmentPath, '-f', 'compose.supabase.local.yaml', ...args], {
    cwd: root, timeout: 55_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
    env: { ...process.env, ...saved,
      BUMP_LOCAL_SUPABASE_EMAIL_ENABLED: String(settings.emailEnabled),
      BUMP_LOCAL_SUPABASE_DISABLE_SIGNUP: String(!settings.signupEnabled),
      BUMP_LOCAL_SUPABASE_MAILER_AUTOCONFIRM: String(!settings.emailConfirmationRequired),
    },
  });
}

function validateSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      !Object.keys(settings).length || Object.entries(settings).some(([name, value]) => !authSettingNames.includes(name) || typeof value !== 'boolean')) {
    throw new Error('Local authentication settings must contain only emailEnabled, signupEnabled or emailConfirmationRequired booleans.');
  }
  return { ...settings };
}

function savedAuthSettings(saved) {
  const flag = (name, fallback) => {
    if (saved[name] === undefined) return fallback;
    if (!['true', 'false'].includes(saved[name])) throw new Error('The local authentication environment contains an invalid setting.');
    return saved[name] === 'true';
  };
  return {
    emailEnabled: flag('BUMP_LOCAL_SUPABASE_EMAIL_ENABLED', true),
    signupEnabled: !flag('BUMP_LOCAL_SUPABASE_DISABLE_SIGNUP', false),
    emailConfirmationRequired: !flag('BUMP_LOCAL_SUPABASE_MAILER_AUTOCONFIRM', false),
  };
}

async function verifyLocalAuthSettings(saved, expected) {
  const origin = 'http://127.0.0.1:54321';
  if (saved.BUMP_LOCAL_SUPABASE_URL !== origin || !saved.BUMP_LOCAL_SUPABASE_ANON_KEY) {
    throw new Error('The isolated local authentication service is not configured.');
  }
  await waitFor(`${origin}/auth/v1/health`, 10_000);
  const response = await fetch(`${origin}/auth/v1/settings`, {
    headers: { apikey: saved.BUMP_LOCAL_SUPABASE_ANON_KEY }, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('The local authentication service did not become ready.');
  const value = await response.json();
  const observed = { emailEnabled: value.external?.email === true, signupEnabled: value.disable_signup !== true, emailConfirmationRequired: value.mailer_autoconfirm !== true };
  if (authSettingNames.some(name => observed[name] !== expected[name])) throw new Error('The local authentication service did not apply its settings.');
  return observed;
}

/** The injectable commands let tests exercise persistence/rollback without restarting Docker. */
export function createLocalSupabaseAuthConfigurator({ environmentPath = supabaseEnvironmentPath, compose = configureCompose, verify = verifyLocalAuthSettings } = {}) {
  let queue = Promise.resolve();
  return function configure(settings) {
    let selected;
    try { selected = validateSettings(settings); } catch (error) { return Promise.reject(error); }
    const change = queue.then(async () => {
      const stat = fs.lstatSync(environmentPath);
      if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077))) {
        throw new Error('Local authentication requires a private regular environment file. Run npm run local:supabase.');
      }
      const original = fs.readFileSync(environmentPath);
      const saved = dotenv.parse(original);
      if (saved.BUMP_LOCAL_SUPABASE_URL !== 'http://127.0.0.1:54321') throw new Error('Only the isolated local authentication service can be configured.');
      const previous = savedAuthSettings(saved);
      const expected = { ...previous, ...selected };
      if (authSettingNames.every(name => expected[name] === previous[name])) {
        // Still verify the running service; saved configuration is not evidence.
        try { return await verify(saved, expected); } catch { /* Reconcile drift by restarting the two services. */ }
      }
      const next = { ...saved,
        BUMP_LOCAL_SUPABASE_EMAIL_ENABLED: String(expected.emailEnabled),
        BUMP_LOCAL_SUPABASE_DISABLE_SIGNUP: String(!expected.signupEnabled),
        BUMP_LOCAL_SUPABASE_MAILER_AUTOCONFIRM: String(!expected.emailConfirmationRequired),
      };
      writeEnvironment(environmentPath, next);
      try {
        await compose([...recreateAuth], next, environmentPath);
        return await verify(next, expected);
      } catch {
        // Restore the exact file and service configuration. Never delete volumes,
        // recreate PostgreSQL/Mailpit, or expose their credentials in errors.
        let restoredOnDisk = false;
        try {
          writePrivateFile(environmentPath, original);
          restoredOnDisk = true;
          await compose([...recreateAuth], saved, environmentPath);
          await verify(saved, previous);
        } catch {
          throw new Error(restoredOnDisk
            ? 'Local authentication could not restart. Previous settings were restored on disk; run npm run local:supabase to recover the service.'
            : 'Local authentication could not restore its saved settings. Check the private local Supabase environment file before restarting the service.');
        }
        throw new Error('Local authentication could not apply these settings. Previous settings have been restored.');
      }
    });
    queue = change.catch(() => {});
    return change;
  };
}

/** Called only by the local credential broker, never by hosted workloads. */
export const configureLocalSupabaseAuth = createLocalSupabaseAuthConfigurator();

async function waitForLocalDataApi(saved) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${saved.BUMP_LOCAL_SUPABASE_URL}/rest/v1/`, { headers: { apikey: saved.BUMP_LOCAL_SUPABASE_ANON_KEY }, signal: AbortSignal.timeout(3000) });
      if (response.ok) return;
    } catch { /* The Data API may still be starting. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('The local Supabase Data API did not become ready.');
}

async function main() {
  const action = process.argv[2] || 'start';
  if (!['start', 'stop', 'status'].includes(action)) throw new Error('Usage: node scripts/local-supabase.mjs [start|stop|status]');
  if (action === 'start') {
    const saved = prepareEnvironment();
    await supabaseCompose(['up', '-d', '--quiet-pull', '--wait', '--wait-timeout', '180'], saved);
    await waitFor(`${saved.BUMP_LOCAL_SUPABASE_URL}/auth/v1/health`);
    await waitFor('http://127.0.0.1:54323/api/v1/info');
    await waitForLocalDataApi(saved);
    console.log('\nLocal Supabase Auth and Data API ready: http://127.0.0.1:54321');
    console.log('Confirmation and recovery inbox: http://127.0.0.1:54323');
    console.log('Open Connectors → Supabase → Use Supabase and choose Use local Supabase on a test project.');
    return;
  }
  const saved = readLocalSupabaseEnvironment();
  await supabaseCompose(action === 'stop' ? ['stop'] : ['ps'], saved);
  if (action === 'stop') console.log('Local Supabase stopped. Accounts and captured email are retained for the next start.');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
