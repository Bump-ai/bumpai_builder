import test from 'node:test';
import assert from 'node:assert/strict';
import { explicitlyRequestsSupabase, isSupabaseRetry, supabaseGenerationPolicy } from '../services/supabase/generation-policy.js';
import { NATIVE_DATABASE_MESSAGE, requireSupabaseProjectChoice, SUPABASE_DISABLED_MESSAGE } from '../services/supabase/connector-policy.js';
import { GetSupabaseSchemaTool } from '../tools/GetSupabaseSchemaTool.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { AppDatabaseBinding } from '../models/AppDatabase.mongoose.js';
import { ProjectSupabaseBinding } from '../models/ProjectSupabaseBinding.mongoose.js';
import { ResendLink } from '../models/Resend.mongoose.js';
import { GitHubApiLink } from '../models/GitHub.mongoose.js';
import { SearchConsoleLink, SearchConsoleConnection } from '../models/ProjectSearchConsole.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import { prepareSupabaseBuild, verifySupabaseBuildCurrent } from '../services/supabase/SupabaseBuildContract.js';
import { runSecurityPipeline } from '../services/app-security/pipeline.js';
import { inspectSecuritySource, redactSecurityText } from '../services/app-security/analysis.js';
import { connectorTimelineResult } from '../services/runTimeline.js';

test('only a direct Supabase request selects it for an unbound project', () => {
  for (const prompt of [
    'Use Supabase as the database for this app.',
    'Build a notes app backed by Supabase.',
    'Connect this app to Supabase and use it for persistent data.',
    'Supabase',
  ]) assert.equal(explicitlyRequestsSupabase(prompt), true, prompt);

  for (const prompt of [
    'Make a static portfolio.',
    'Use Bump AI Database instead of Supabase.',
    'Build the app without Supabase.',
    'How does Supabase work?',
    'Compare Bump AI Database and Supabase.',
  ]) assert.equal(explicitlyRequestsSupabase(prompt), false, prompt);
});

test('a short retry preserves the provider choice after a blocked response', () => {
  assert.equal(isSupabaseRetry('I enabled it, please continue.', SUPABASE_DISABLED_MESSAGE), true);
  assert.equal(isSupabaseRetry('Continue', 'The app is ready.'), false);
  assert.equal(isSupabaseRetry('Continue with Bump AI Database', SUPABASE_DISABLED_MESSAGE), false);
});

test('a native database claim blocks linking and direct Supabase schema tools before provisioning finishes', async (t) => {
  const project = { _id: 'a'.repeat(24), workspaceId: 'b'.repeat(24), userId: 'owner' };
  const noLinks = () => ({ select: () => ({ lean: async () => [] }) });
  t.mock.method(ResendLink, 'find', noLinks);
  t.mock.method(GitHubApiLink, 'find', noLinks);
  t.mock.method(SearchConsoleLink, 'find', noLinks);
  t.mock.method(SearchConsoleConnection, 'find', noLinks);
  const aiProjectId = 'c'.repeat(24);
  let nativeClaim: 'bump' | undefined = 'bump';
  let nativeBinding = false;
  let workspaceEnabled = true;
  let staleSupabaseBinding = true;
  const selectable = <T>(read: () => T) => ({ select: () => ({ lean: async () => read() }) });
  t.mock.method(ProjectMetadata, 'findById', () => selectable(() => ({ databaseProvider: nativeClaim })));
  t.mock.method(ProjectMetadata, 'findOne', () => Object.assign(Promise.resolve(project), selectable(() => project)));
  t.mock.method(AppDatabaseBinding, 'exists', async () => nativeBinding ? { _id: project._id } : null);
  t.mock.method(ProjectSupabaseBinding, 'exists', async () => staleSupabaseBinding ? { _id: project._id } : null);
  t.mock.method(ProjectSupabaseBinding, 'findOne', () => selectable(() => staleSupabaseBinding ? { local: false } : null));
  t.mock.method(Workspace, 'findById', () => selectable(() => ({ supabaseConnectorEnabled: workspaceEnabled })));
  const claim = t.mock.method(ProjectMetadata, 'updateOne', async () => ({ matchedCount: 1 }));
  const blocked = { code: 'SUPABASE_NATIVE_DATABASE', message: NATIVE_DATABASE_MESSAGE };

  await assert.rejects(requireSupabaseProjectChoice(project.workspaceId, project._id), blocked);
  await assert.rejects(requireSupabaseProjectChoice(project.workspaceId, project._id, true), blocked);
  await assert.rejects(new GetSupabaseSchemaTool('project-' + aiProjectId, project.userId).execute(), blocked);
  assert.equal(claim.mock.callCount(), 0);

  nativeClaim = undefined;
  nativeBinding = true;
  workspaceEnabled = false;
  assert.deepEqual(await supabaseGenerationPolicy(aiProjectId, project.userId, 'Use Supabase'), {
    mode: 'bump', blocked: NATIVE_DATABASE_MESSAGE,
  });
  await assert.rejects(requireSupabaseProjectChoice(project.workspaceId, project._id), blocked);

  nativeBinding = false;
  staleSupabaseBinding = false;
  workspaceEnabled = true;
  await requireSupabaseProjectChoice(project.workspaceId, project._id, true);
  assert.equal(claim.mock.callCount(), 1);
});

test('linking an organization or project alone does not require app source to use Supabase', async () => {
  const files = new Map<string, string>();
  const runner = {
    listFiles: async () => [...files.keys()],
    readFile: async (_id: string, path: string) => files.get(path)!,
    writeFile: async (_id: string, path: string, content: string) => { files.set(path, content); },
  };
  const config = async () => ({
    projectRef: 'abcdefghijklmnopqrst',
    url: 'https://abcdefghijklmnopqrst.supabase.co',
    publishableKey: 'sb_publishable_test_fixture_key_value',
  });
  assert.equal(await prepareSupabaseBuild('fixture', runner, config), null);
  await verifySupabaseBuildCurrent('fixture', null, runner, config);
  assert.equal(files.get('public/bump-auth.json'), 'null\n');

  files.set('src/integrations/supabase/config.ts', 'unverified');
  await assert.rejects(prepareSupabaseBuild('fixture', runner, async () => null), { code: 'SUPABASE_AUTH_REBUILD_REQUIRED' });
  await assert.rejects(prepareSupabaseBuild('fixture', runner, config), { code: 'SUPABASE_AUTH_REBUILD_REQUIRED' });
});

test('Deep Security Scan reports Supabase catalog drift without claiming runtime fixtures passed', async () => {
  const result = await runSecurityPipeline({
    projectId: 'fixture', files: [], missing: [], sourceIncomplete: false, includeUi: false, purpose: '',
    supabase: { catalog: { fingerprint: 'fixture', unrecognized: 1, truncated: false, tables: [
      { name: 'notes', accessMode: 'private', policyStatus: 'changed' },
    ] }, auth: { emailEnabled: true, signupEnabled: true, emailConfirmationRequired: true } },
  }, {
    phase: async () => {},
    review: async () => ({ model: 'fixture', findings: [] }),
    testAccess: async () => assert.fail('Native runtime fixtures must not run for Supabase'),
    ui: async () => assert.fail('Extended UI was not requested'),
  });
  assert.equal(result.coverage, 'partial');
  assert.ok(result.findings.some(item => item.table === 'notes' && item.severity === 'critical'));
  assert.equal(result.stages.find(item => item.id === 'permissions')?.status, 'not_run');
});

test('connector timeline and security reports omit provider credentials and row values', () => {
  const secret = 'sb_secret_example_private_credential';
  const detail = connectorTimelineResult('setup_supabase_data', {
    success: true, projectRef: secret,
    changes: [{ table: 'notes', action: 'add_columns', columns: ['title', "private value"] }],
    schema: { tables: [{ name: 'notes', rows: [{ password: secret }] }] },
  });
  assert.match(detail!.text, /Added columns to `notes` \(`title`\)/);
  assert.doesNotMatch(detail!.text, /private value|sb_secret|password/);
  assert.equal(redactSecurityText(secret), '[credential redacted]');
  assert.ok(inspectSecuritySource([{ path: 'src/App.tsx', content: `export const config = "${secret}"` }]).length);
});
