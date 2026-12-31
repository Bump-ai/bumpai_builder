import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { localDirectory, localEnvironment } from './local-env.mjs';

// Deliberately interrupts only the completed live acceptance project's runner.
// Run after test:local:live has passed and while that project is otherwise idle.
// The running API owns recreation; this script must never instantiate its runtime.
const execFileAsync = promisify(execFile);
const OBJECT_ID = /^[a-f\d]{24}$/;
const CONTAINER_ID = /^[a-f\d]{64}$/;
const CHECKPOINT_ID = /^checkpoint-\d{10,20}$/;
const markerPath = path.join(localDirectory, 'live-e2e-result.json');
const resultPath = path.join(localDirectory, 'live-recreation-result.json');
const hash = value => createHash('sha256').update(value).digest('hex');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

class RecreationError extends Error {}
function requireValue(condition, message) {
  if (!condition) throw new RecreationError(message);
}

async function readMarker() {
  let raw;
  let marker;
  try {
    raw = await fs.readFile(markerPath, 'utf8');
    marker = JSON.parse(raw);
  } catch {
    throw new RecreationError('A readable live acceptance result is required. Run test:local:live first.');
  }
  requireValue(marker?.createdBy === 'live-acceptance' && marker.status === 'passed',
    'Refusing recreation: live acceptance has not passed.');
  requireValue(OBJECT_ID.test(marker.projectId) && OBJECT_ID.test(marker.aiProjectId),
    'The acceptance result must identify its metadata and AI projects.');
  requireValue(Array.isArray(marker.checkpoints) && marker.checkpoints.length > 0 &&
    marker.checkpoints.every(id => typeof id === 'string' && CHECKPOINT_ID.test(id)),
  'The acceptance result must contain valid accepted checkpoints.');
  return { marker, fingerprint: hash(raw) };
}

function checkpointPointer(project, marker) {
  requireValue(project?._id === marker.projectId && project.aiProjectId === marker.aiProjectId &&
    project.userId === 'local|owner', 'Project identity or local ownership does not match acceptance.');
  requireValue(project.status === 'active' && project.hasSuccessfulBuild === true &&
    project.checkpointRestoreStatus !== 'restoring', 'Project must be active, idle, and successfully built.');
  requireValue(CHECKPOINT_ID.test(project.lastCheckpointId) &&
    marker.checkpoints.includes(project.lastCheckpointId) &&
    project.checkpoints?.some(checkpoint => checkpoint.id === project.lastCheckpointId),
  'The latest checkpoint must belong to this passed acceptance project.');
  requireValue(/^\d+$/.test(project.checkpointGeneration) && /^\d+$/.test(project.checkpointManifestGeneration) &&
    typeof project.checkpointChecksum === 'string' && project.checkpointChecksum.length > 0 &&
    Number.isSafeInteger(project.checkpointSizeBytes) && project.checkpointSizeBytes > 0,
  'The latest checkpoint must have complete artifact and manifest pointers.');
  return {
    checkpointId: project.lastCheckpointId,
    generation: project.checkpointGeneration,
    checksum: project.checkpointChecksum,
    manifestGeneration: project.checkpointManifestGeneration,
    sizeBytes: project.checkpointSizeBytes,
  };
}

let report;
let stage = 'preflight';

async function main() {
  // Reject an unfinished marker before loading local secrets or contacting services.
  const { marker, fingerprint } = await readMarker();
  const env = localEnvironment();
  Object.assign(process.env, env);
  const { assertLocalConfiguration, isLocalMode } = await import('../server/local/config.ts');
  requireValue(isLocalMode() && env.BUMP_LOCAL_LLM_MODE === 'live', 'The live local profile is required.');
  assertLocalConfiguration();
  const { createLocalAccessToken, LOCAL_USERS } = await import('../server/local/auth.ts');
  const projectRoute = `/projects/${marker.projectId}`;
  const runnerOwner = hash(path.resolve(env.BUMP_LOCAL_DATA_DIR, 'runners')).slice(0, 10);
  const runnerPrefix = `bump-local-${runnerOwner}-${marker.aiProjectId}`;

  async function api(route, method = 'GET', body, expectedStatus = 200) {
    // Local access tokens last 15 minutes; a slow recreation may outlive one token.
    const token = createLocalAccessToken(LOCAL_USERS[0]).token;
    let response;
    try {
      response = await fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api${route}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      throw new RecreationError(`Local API request failed during ${stage}.`);
    }
    // Native fetch uses properties, unlike Playwright's APIResponse methods.
    requireValue(response.ok && response.status === expectedStatus,
      `Local API returned HTTP ${response.status} during ${stage}.`);
    try { return await response.json(); }
    catch { throw new RecreationError('Local API returned invalid JSON.'); }
  }

  async function docker(args, timeout = 30_000) {
    try {
      const result = await execFileAsync(env.BUMP_LOCAL_DOCKER_COMMAND || 'docker', args, {
        env, timeout, maxBuffer: 1024 * 1024, encoding: 'utf8',
      });
      return result.stdout.trim();
    } catch {
      // Do not print command errors, environment values, or raw inspect output.
      throw new RecreationError(`Docker operation failed during ${stage}.`);
    }
  }

  async function containers() {
    const ids = (await docker(['ps', '--quiet', '--no-trunc',
      '--filter', 'label=bumpai.local=true',
      '--filter', `label=bumpai.local.owner=${runnerOwner}`,
      '--filter', `label=bumpai.local.project=${marker.aiProjectId}`,
    ])).split('\n').filter(Boolean);
    requireValue(ids.length === 2 && ids.every(id => CONTAINER_ID.test(id)),
      'Exactly two running containers must belong to the accepted local project.');
    // Inspect only selected fields; never request Config.Env or whole-container JSON.
    const format = '{"id":{{json .Id}},"name":{{json .Name}},"running":{{json .State.Running}},' +
      '"local":{{json (index .Config.Labels "bumpai.local")}},' +
      '"owner":{{json (index .Config.Labels "bumpai.local.owner")}},' +
      '"project":{{json (index .Config.Labels "bumpai.local.project")}},' +
      '"role":{{json (index .Config.Labels "bumpai.local.role")}}}';
    let inspected;
    try { inspected = (await docker(['inspect', '--format', format, ...ids])).split('\n').map(line => JSON.parse(line)); }
    catch { throw new RecreationError('Unable to verify the selected project containers.'); }
    requireValue(inspected.length === 2 && inspected.every(container =>
      ids.includes(container.id) && container.running === true && container.local === 'true' &&
      container.owner === runnerOwner && container.project === marker.aiProjectId &&
      ['agent', 'gateway'].includes(container.role) && container.name === `/${runnerPrefix}-${container.role}`),
    'Container identity, ownership, or role verification failed.');
    const pair = Object.fromEntries(inspected.map(container => [container.role, container.id]));
    requireValue(pair.agent && pair.gateway && pair.agent !== pair.gateway,
      'The project must have exactly one running agent and one gateway.');
    return pair;
  }

  const health = await api('/internal/health');
  requireValue(health.status === 'ok' && health.localProviderMode === 'live',
    'The running API must use the live local provider.');
  const getProject = async () => (await api(projectRoute)).project;
  const initialProject = await getProject();
  const checkpoint = checkpointPointer(initialProject, marker);
  requireValue(OBJECT_ID.test(initialProject.sessionId), 'The project must have a current session.');

  async function requireIdle() {
    const resumed = await api(`/project/resume/${marker.aiProjectId}?stateOnly=true`);
    requireValue(resumed.sessionId === initialProject.sessionId && resumed.isAiActive === false &&
      resumed.activeRequest === null && resumed.hasSuccessfulBuild === true,
    'The accepted project must have no active generation request.');
  }
  await requireIdle();
  const before = await containers();
  const bundle = await api(`${projectRoute}/source-bundle`);
  requireValue(bundle.schemaVersion === 1 && bundle.projectId === marker.aiProjectId &&
    bundle.checkpointId === checkpoint.checkpointId && bundle.generation === checkpoint.generation &&
    Array.isArray(bundle.files) && bundle.files.length > 0,
  'Saved source must match the accepted latest checkpoint.');
  const expectedOmissions = new Set([
    'generated_or_dependency_directory', 'dependency_manifest', 'secret_file', 'empty_file', 'binary_file',
  ]);
  requireValue(Array.isArray(bundle.omitted) && bundle.omittedFileCount === bundle.omitted.length,
    'Source omission details are incomplete; this checkpoint cannot be fully preflighted.');
  requireValue(bundle.omitted.every(omission => expectedOmissions.has(omission.reason)),
  'Source inspection must not omit files for unsafe paths, links, or size limits.');
  const expected = new Map();
  for (const file of bundle.files) {
    requireValue(typeof file.path === 'string' && file.path.length > 0 && !file.path.includes('\\') &&
      !file.path.startsWith('/') && file.path.split('/').every(part => part && part !== '.' && part !== '..') &&
      !expected.has(file.path) && typeof file.content === 'string', 'Saved source contains an invalid file entry.');
    expected.set(file.path, hash(file.content));
  }
  requireValue([...expected.keys()].some(filename => /^src\/.*\.(tsx|jsx)$/.test(filename)),
    'Saved source must include the generated application.');

  async function actualSourceMatches() {
    for (const [filename, expectedHash] of expected) {
      const file = await api(`${projectRoute}/files/read`, 'POST', { path: filename });
      requireValue(file.success === true && typeof file.content === 'string' && hash(file.content) === expectedHash,
        `Actual runner source differs from the saved checkpoint during ${stage}.`);
    }
  }
  await actualSourceMatches();
  requireValue((await readMarker()).fingerprint === fingerprint, 'The acceptance marker changed during preflight.');
  requireValue(JSON.stringify(checkpointPointer(await getProject(), marker)) === JSON.stringify(checkpoint),
    'The checkpoint changed during preflight.');
  const readyPair = await containers();
  requireValue(readyPair.agent === before.agent && readyPair.gateway === before.gateway,
    'The project containers changed during preflight.');
  await requireIdle();

  report = {
    createdBy: 'live-recreation', projectId: marker.projectId, aiProjectId: marker.aiProjectId,
    checkpoint, before, sourceFileCount: expected.size, omittedFileCount: bundle.omittedFileCount,
    sourceSha256: hash(JSON.stringify([...expected.entries()].sort(([left], [right]) => left.localeCompare(right)))),
    startedAt: new Date().toISOString(), status: 'running',
  };
  await fs.writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(`Preflight passed for ${marker.projectId}; recreating its two containers from the accepted checkpoint.`);
  stage = 'stopping selected containers';
  let stopFailed = false;
  try { await docker(['stop', '--time', '15', before.agent, before.gateway], 45_000); }
  catch { stopFailed = true; }

  // Always ask the owning API to restore after a stop attempt, including partial failure.
  stage = 'checkpoint restoration';
  const restore = await api(`${projectRoute}/checkpoints/${checkpoint.checkpointId}/restore`, 'POST', {}, 202);
  requireValue(restore.success === true && typeof restore.operationId === 'string' &&
    /^[a-f\d-]{36}$/.test(restore.operationId), 'The API did not accept a checkpoint restore operation.');
  const deadline = Date.now() + 12 * 60_000;
  let restoredProject;
  while (Date.now() < deadline) {
    const current = await getProject();
    requireValue(current.checkpointRestoreOperationId === restore.operationId &&
      current.checkpointRestoreCheckpointId === checkpoint.checkpointId, 'The restore operation lost its project fence.');
    requireValue(current.checkpointRestoreStatus !== 'failed', 'The API reported checkpoint restoration failure.');
    if (current.checkpointRestoreStatus === 'succeeded') { restoredProject = current; break; }
    await pause(1000);
  }
  requireValue(restoredProject, 'Timed out waiting for the API to restore the selected checkpoint.');
  requireValue(JSON.stringify(checkpointPointer(restoredProject, marker)) === JSON.stringify(checkpoint),
    'The restored checkpoint artifact pointers changed.');
  stage = 'source verification after recreation';
  const after = await containers();
  requireValue(![before.agent, before.gateway].includes(after.agent) &&
    ![before.agent, before.gateway].includes(after.gateway), 'Both project containers must be newly created.');
  await requireIdle();
  await actualSourceMatches();
  requireValue(!stopFailed, 'The API restored the project, but the Docker stop operation did not complete cleanly.');
  const finalPair = await containers();
  requireValue(finalPair.agent === after.agent && finalPair.gateway === after.gateway,
    'The restored containers changed during source verification.');
  requireValue(JSON.stringify(checkpointPointer(await getProject(), marker)) === JSON.stringify(checkpoint),
    'The checkpoint changed during source verification.');
  await requireIdle();
  report = { ...report, after, operationId: restore.operationId, verifiedAt: new Date().toISOString(), status: 'passed' };
  await fs.writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(`PASS recreated both containers; ${expected.size} actual source files match the same checkpoint (${bundle.omittedFileCount} filtered files excluded).`);
}

try { await main(); }
catch (error) {
  if (report) await fs.writeFile(resultPath, `${JSON.stringify({ ...report, status: 'failed', stage }, null, 2)}\n`,
    { mode: 0o600 }).catch(() => {});
  console.error(`FAIL ${error instanceof RecreationError ? error.message : `Local recreation stopped during ${stage}.`}`);
  process.exitCode = 1;
}
