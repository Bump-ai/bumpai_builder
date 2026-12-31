import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertLocalConfiguration, isLocalMode } from '../local/config.js';
import { generateLocalFavicon } from '../local/provider.js';

const execFileAsync = promisify(execFile);
const workerFlag = 'BUMP_LOCAL_RUNTIME_TEST_WORKER';
const successMarker = 'Local runtime integration acceptance passed';

interface TestProject {
  id: string;
  aiProjectId: string;
  sessionId: string;
}

interface TestContainer {
  id: string;
  role: 'agent' | 'gateway';
  network: string;
  user: string;
  mounts: Array<{ Destination: string; RW: boolean }>;
  ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null>;
}

function requireLocalProfile(): void {
  assert.equal(isLocalMode(), true, 'Run this test with npm run test:local and the local app running');
  assertLocalConfiguration();
}

async function projectContainers(aiProjectId: string): Promise<TestContainer[]> {
  assert.match(aiProjectId, /^[a-f\d]{24}$/i);
  const command = process.env.BUMP_LOCAL_DOCKER_COMMAND || 'docker';
  const { stdout } = await execFileAsync(command, ['ps', '-aq', '--filter', `label=bumpai.local.project=${aiProjectId}`], { timeout: 15000 });
  const ids = stdout.trim().split(/\s+/).filter(Boolean);
  if (!ids.length) return [];
  // Inspect only the configuration under test; never emit container credentials.
  const format = '{"id":{{json .Id}},"role":{{json (index .Config.Labels "bumpai.local.role")}},"network":{{json .HostConfig.NetworkMode}},"user":{{json .Config.User}},"mounts":{{json .Mounts}},"ports":{{json .NetworkSettings.Ports}}}';
  const result = await execFileAsync(command, ['inspect', '--format', format, ...ids], { timeout: 15000 });
  return result.stdout.trim().split('\n').map((line) => JSON.parse(line) as TestContainer);
}

async function runAcceptance(): Promise<void> {
  requireLocalProfile();
  // Imports stay behind the local guard because application singletons connect
  // to Redis and capture database/storage configuration when they are loaded.
  const { connectDB, closeDB } = await import('../services/db.js');
  const { localRunnerRuntime: runtime } = await import('../local/runnerRuntime.js');
  const { RemoteExecutionService: agent } = await import('../services/RemoteExecutionService.js');
  const { CheckpointService } = await import('../services/CheckpointService.js');
  const { default: ProjectMetadata } = await import('../models/ProjectMetadata.mongoose.js');
  const { default: BuilderRunRevision } = await import('../models/BuilderRunRevision.mongoose.js');
  const { Session } = await import('../models.js');
  const { saveProjectFile } = await import('../controllers/projectDraftController.js');
  const { finishDirectCodeBatch, persistProjectDraft } = await import('../services/ProjectDraftService.js');
  const { createLocalAccessToken, LOCAL_USERS } = await import('../local/auth.js');
  const user = LOCAL_USERS[0];
  const token = createLocalAccessToken(user).token;
  const apiOrigin = process.env.BUMP_LOCAL_API_ORIGIN!;
  const request = (route: string, method = 'GET', body?: unknown) => fetch(`${apiOrigin}${route}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  let project: TestProject | undefined;
  try {
    assert.equal((await request('/api/internal/health')).status, 200, 'Start the local app before running runtime acceptance');
    await connectDB();
    const response = await request('/api/projects', 'POST', {
      name: `Runtime integration ${randomUUID()}`,
      workspaceId: '000000000000000000000101',
      templateId: '000000000000000000000201',
    });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    project = body.project as TestProject;
    assert.match(project.id, /^[a-f\d]{24}$/i);
    assert.match(project.aiProjectId, /^[a-f\d]{24}$/i);
    for (let attempt = 0; attempt < 80; attempt++) {
      const current = await ProjectMetadata.findById(project.id);
      if (current?.lastCheckpointId && current.status === 'active') break;
      assert.notEqual(attempt, 79, 'Initial template checkpoint did not become ready');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    const first = await runtime.ensureReady(project.aiProjectId);
    const starter = await ProjectMetadata.findById(project.id).lean();
    assert.equal(starter?.checkpoints?.length, 1);
    assert.equal(starter?.checkpoints?.[0].title, 'Default template (no app built)');
    const baseline = await CheckpointService.createCheckpoint(user.sub, project.id, project.aiProjectId, project.sessionId);
    assert.equal(baseline.checkpointId, starter?.lastCheckpointId, 'The unchanged first run reuses its template checkpoint');
    assert.equal(baseline.reused, true);
    assert.equal(new URL(first.publicUrl).hostname, '127.0.0.1');
    assert.equal((await fetch(first.publicUrl, { signal: AbortSignal.timeout(10000) })).status, 200);
    const healthUrl = `${first.baseUrl}/_agent/health`;
    assert.equal((await fetch(healthUrl, { signal: AbortSignal.timeout(10000) })).status, 403);
    assert.equal((await fetch(healthUrl, {
      headers: { ...first.headers, 'x-agent-secret': 'invalid' }, signal: AbortSignal.timeout(10000),
    })).status, 403);

    const originalContainers = await projectContainers(project.aiProjectId);
    assert.equal(originalContainers.length, 2);
    const gateway = originalContainers.find((container) => container.role === 'gateway')!;
    const executor = originalContainers.find((container) => container.role === 'agent')!;
    assert.ok(gateway && executor);
    assert.equal(executor.network, `container:${gateway.id}`, 'Only the network namespace is shared with the gateway');
    assert.equal(executor.user, '2000:2000');
    assert.equal(executor.mounts.length, 0, 'Generated code has no host filesystem mounts');
    assert.equal(gateway.user, '1000:1000');
    assert.equal(gateway.ports['3000/tcp']?.[0]?.HostIp, '127.0.0.1');
    assert.ok(gateway.mounts.some((mount) => mount.Destination === '/var/run/secrets/bumpai/agent-secret' && !mount.RW));
    const isolation = await agent.exec(project.aiProjectId,
      'test ! -e /var/run/docker.sock && test ! -r /var/run/secrets/bumpai/agent-secret && node -e "if (process.env.AGENT_SECRET || process.env.MONGODB_URI || process.env.CREDENTIAL_BROKER_INTERNAL_SECRET) process.exit(1)"');
    assert.equal(isolation.success, true, 'Generated processes must not receive host control credentials');

    let source = 'export default function App() { return <main style={{padding:40}}><h1>Local Docker acceptance</h1><p>Real files, native Chromium, and durable restore.</p><button onClick={() => document.body.dataset.clicked = "yes"}>Check interaction</button></main>; }\n';
    await agent.writeFile(project.aiProjectId, 'src/App.tsx', source);
    await agent.writeFile(project.aiProjectId, 'public/favicon.svg', generateLocalFavicon('Local Docker acceptance', ''));
    assert.equal(await agent.readFile(project.aiProjectId, 'src/App.tsx'), source);
    for (const hasChanges of [true, false]) {
      const gitCheck = await fetch(`${first.baseUrl}/_agent/git/check-changes`, {
        method: 'POST', headers: { ...first.headers, 'content-type': 'application/json' },
        body: '{}', signal: AbortSignal.timeout(60000),
      });
      assert.equal(gitCheck.status, 200, 'Git change detection must succeed without the checkpoint fallback');
      assert.equal((await gitCheck.json()).hasChanges, hasChanges);
    }
    for (const revision of [1, 2]) {
      if (revision === 2) {
        source = source.replace('Local Docker acceptance', 'Repeated Docker acceptance');
        await agent.writeFile(project.aiProjectId, 'src/App.tsx', source);
      }
      const build = await agent.verifyBuild(project.aiProjectId);
      assert.equal(build.success, true, `Build ${revision}: ${build.output}`);
      const diagnosis = await agent.diagnoseBuild(project.aiProjectId);
      assert.equal(diagnosis.success, true, `Diagnostics ${revision}: ${JSON.stringify(diagnosis)}`);
      const releasedPort = await agent.exec(project.aiProjectId,
        'node -e \'const server = require("node:net").createServer(); server.once("error", () => process.exit(1)); server.listen(5174, "127.0.0.1", () => server.close());\'');
      assert.equal(releasedPort.success, true, `Diagnostics ${revision} must release its preview port`);
    }
    const screenshot = await agent.captureScreenshot(project.aiProjectId);
    assert.equal(screenshot.success, true, JSON.stringify(screenshot));
    assert.ok(screenshot.path);
    const image = await agent.downloadFile(project.aiProjectId, screenshot.path);
    assert.ok(image.length > 1000);
    assert.deepEqual(image.subarray(0, 3), Buffer.from([0xff, 0xd8, 0xff]), 'The screenshot contains JPEG image bytes');

    const checkpoint = await CheckpointService.createCheckpoint(user.sub, project.id, project.aiProjectId, project.sessionId);
    const persisted = await ProjectMetadata.findById(project.id).lean();
    assert.equal(persisted?.checkpoints?.length, 2, 'A changed draft adds one checkpoint after the template');
    assert.equal(persisted?.lastCheckpointId, checkpoint.checkpointId);
    assert.equal(persisted?.checkpointGeneration, checkpoint.generation);
    assert.equal(persisted?.checkpointChecksum, checkpoint.checksum);
    assert.equal(persisted?.checkpointManifestGeneration, checkpoint.manifestGeneration);
    assert.equal(persisted?.activeRunnerId, first.runnerId);
    assert.equal(persisted?.runnerLeaseVersion, first.leaseVersion);

    // Exercise the real Code controller against the actual runner filesystem,
    // Mongo replica set and storage emulator. The API lives in a separate
    // process, so it does not own the runner created by this test worker.
    const { id, aiProjectId } = project;
    const session = await Session.findOne({ project: aiProjectId }).orFail();
    const save = async (path: string, content: string, expectedContent: string, durable = true) => {
      const row = await ProjectMetadata.findById(id).orFail();
      row.hasSuccessfulBuild = true; // Keep static preview scheduling out of this source test.
      let status = 200;
      let payload: unknown;
      const res = { status(code: number) { status = code; return res; }, setHeader() {}, json(body: unknown) { payload = body; } };
      await saveProjectFile({ project: row, userProjectRole: 'owner', body: { path, content, expectedContent } } as any, res as any);
      assert.equal(status, 200, JSON.stringify(payload));
      assert.deepEqual(payload, { success: true, durable, content });
    };
    const favicon = await agent.readFile(aiProjectId, 'public/favicon.svg');
    const initialSource = source;
    source += '// first Code save\n';
    const saveStarted = Date.now();
    await save('src/App.tsx', source, initialSource);
    const edit = await ProjectMetadata.findById(id).orFail().lean();
    assert.ok(edit.directCodeBatch?.id);
    assert.ok(edit.runnerLastPromptAt && +edit.runnerLastPromptAt >= saveStarted);
    assert.equal(edit.directCodeBatch.beforeCheckpointId, checkpoint.checkpointId);
    const newFavicon = favicon.replace('</svg>', '<!-- Code edit --></svg>');
    assert.notEqual(newFavicon, favicon);
    await save('public/favicon.svg', newFavicon, favicon);
    const rolled = await ProjectMetadata.findById(id).orFail().lean();
    assert.equal(rolled.directCodeBatch?.id, edit.directCodeBatch.id);
    assert.equal(rolled.checkpoints.length, persisted!.checkpoints.length + 1);
    assert.equal(rolled.checkpoints.some((row: { id: string }) => row.id === edit.lastCheckpointId), false);
    assert.equal(rolled.checkpoints.at(-1)?.title, 'Edited 2 files in Code');
    const run = await request(`/api/projects/${id}/runs/${edit.directCodeBatch.id}?includeDiffs=details`);
    assert.equal(run.status, 200);
    const details = await run.json();
    assert.deepEqual(details.changes, [{ path: 'public/favicon.svg', action: 'edit' }, { path: 'src/App.tsx', action: 'edit' }]);
    assert.equal(details.beforeCheckpointId, checkpoint.checkpointId);
    assert.equal(details.afterCheckpointId, rolled.lastCheckpointId);

    await finishDirectCodeBatch(aiProjectId, String(session._id));
    // Model an intervening agent source change and checkpoint. Neither adjacent
    // Code batch may replace this checkpoint or use the previous batch's undo point.
    const agentSource = source + '// agent change\n';
    await agent.writeFile(aiProjectId, 'src/App.tsx', agentSource);
    const agentSave = await persistProjectDraft(aiProjectId, String(session._id), 'Agent checkpoint');
    source = agentSource + '// second Code batch\n';
    await save('src/App.tsx', source, agentSource);
    const open = await ProjectMetadata.findById(id).orFail().lean();
    assert.notEqual(open.directCodeBatch?.id, edit.directCodeBatch.id);
    assert.equal(open.directCodeBatch?.beforeCheckpointId, agentSave.checkpointId);
    const finalSource = source + '// final Code save\n';
    const realCheckpoint = CheckpointService.createCheckpoint;
    try {
      CheckpointService.createCheckpoint = async () => { throw new Error('Simulated transient checkpoint upload failure'); };
      await save('src/App.tsx', finalSource, source, false);
    } finally { CheckpointService.createCheckpoint = realCheckpoint; }
    source = finalSource;
    await runtime.stop(project.aiProjectId);
    assert.deepEqual(await projectContainers(project.aiProjectId), [], 'Stopping removes both project containers');
    const stopped = await ProjectMetadata.findById(project.id).lean();
    assert.equal(stopped?.activeRunnerId, undefined);
    assert.equal(stopped?.runnerLeaseVersion, undefined);
    assert.ok(stopped?.lastCheckpointId);
    assert.equal(stopped?.directCodeBatch, undefined);
    assert.notEqual(stopped?.lastCheckpointId, open.lastCheckpointId, 'shutdown must flush the last successful Code write');
    assert.equal(stopped?.checkpoints.length, open.checkpoints.length, 'shutdown replaces the open batch checkpoint');
    assert.equal(stopped?.checkpoints.some((row: { id: string; title?: string }) => row.id === agentSave.checkpointId && row.title === 'Agent checkpoint'), true);
    assert.equal(stopped?.checkpoints.some((row: { id: string }) => row.id === rolled.lastCheckpointId), true);
    const savedRun = await BuilderRunRevision.findOne({ projectId: aiProjectId, requestId: open.directCodeBatch?.id }).orFail();
    assert.equal(savedRun.afterCheckpointId, stopped?.lastCheckpointId);
    assert.equal(savedRun.title, 'Edited 1 file in Code');
    const history = await Session.findById(session._id).orFail();
    for (const batchId of [open.directCodeBatch?.id, edit.directCodeBatch.id]) {
      assert.equal(history.chatHistory.filter((message: { requestId?: string }) => message.requestId === batchId).length, 1);
    }
    const second = await runtime.ensureReady(project.aiProjectId);
    assert.notEqual(second.leaseVersion, first.leaseVersion);
    assert.notEqual(second.runnerId, first.runnerId);
    const replacementContainers = await projectContainers(project.aiProjectId);
    assert.equal(replacementContainers.length, 2);
    assert.ok(replacementContainers.every((replacement) => originalContainers.every((original) => original.id !== replacement.id)),
      'Restoration must run in newly created containers');
    assert.equal(await agent.readFile(project.aiProjectId, 'src/App.tsx'), source);
    assert.equal((await fetch(second.publicUrl, { signal: AbortSignal.timeout(10000) })).status, 200);
    assert.equal((await fetch(`${second.baseUrl}/_agent/health`, {
      headers: first.headers, signal: AbortSignal.timeout(10000),
    })).status, 403, 'The old control identity cannot operate the replacement runner');
  } finally {
    try {
      if (project) {
        // Scope every cleanup action to the project this test created. The app
        // and any other active preview runner remain available throughout.
        await runtime.stop(project.aiProjectId, { checkpoint: false });
        assert.deepEqual(await projectContainers(project.aiProjectId), []);
        assert.equal((await request(`/api/projects/${project.id}`, 'DELETE')).status, 200);
        await ProjectMetadata.deleteOne({ _id: project.id, aiProjectId: project.aiProjectId, userId: user.sub });
      }
    } finally {
      await closeDB();
    }
  }
}

if (process.env[workerFlag] === 'true') {
  // Existing application singletons own Redis sockets and interval timers.
  // End only this dedicated worker after scoped cleanup, never the test runner.
  void runAcceptance().then(() => {
    console.log(successMarker);
    process.exit(0);
  }, (error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  test('local Docker runtime isolates generated code and restores a verified checkpoint into fresh containers', { timeout: 620000 }, async () => {
    requireLocalProfile();
    const env: NodeJS.ProcessEnv = { ...process.env, [workerFlag]: 'true' };
    delete env.NODE_TEST_CONTEXT;
    try {
      const result = await execFileAsync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], {
        env, timeout: 600000, maxBuffer: 2 * 1024 * 1024,
      });
      assert.ok(result.stdout.includes(successMarker), 'The runtime worker must finish every check and cleanup');
    } catch (error: any) {
      throw new Error(`Local runtime acceptance failed:\n${error.stdout || ''}\n${error.stderr || error.message}`);
    }
  });
}
