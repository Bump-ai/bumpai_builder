import test, { before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { hasBuiltProjectPreview, INITIAL_TEMPLATE_CHECKPOINT_TITLE } from '../services/checkpoints/starter.js';

let controller: typeof import('../controllers/projectDraftController.js');
let remote: typeof import('../services/RemoteExecutionService.js');
let models: typeof import('../models.js');
let projectModel: typeof import('../models/ProjectMetadata.mongoose.js');
let engine: typeof import('../ai-engine/index.js');
let checkpoints: typeof import('../services/CheckpointService.js');
let drafts: typeof import('../services/ProjectDraftService.js');

before(async () => {
  Object.assign(process.env, { NODE_ENV: 'test', BUMP_LOCAL_MODE: 'false', RUNNER_POOL_V2: 'false', ROLE: 'prewarm_worker', REDIS_URI: '', BUMPAI_ENVIRONMENT: 'dev', GCP_BUCKET_NAME: 'draft-test-private' });
  const timers: ReturnType<typeof setInterval>[] = [];
  const original = globalThis.setInterval;
  const timerMock = mock.method(globalThis, 'setInterval', ((...args: Parameters<typeof setInterval>) => { const timer = original(...args); timers.push(timer); return timer; }) as typeof setInterval);
  try {
    [controller, remote, models, projectModel, engine, checkpoints, drafts] = await Promise.all([
      import('../controllers/projectDraftController.js'), import('../services/RemoteExecutionService.js'), import('../models.js'),
      import('../models/ProjectMetadata.mongoose.js'), import('../ai-engine/index.js'),
      import('../services/CheckpointService.js'), import('../services/ProjectDraftService.js'),
    ]);
  } finally { timers.forEach(clearInterval); timerMock.mock.restore(); }
});

const project = () => ({ _id: 'metadata', aiProjectId: '6ae4654b273374294793e3fc', status: 'active', activeVitePodId: 'legacy-runner', hasSuccessfulBuild: true, userId: 'owner' });
function response() {
  return { code: 200, payload: undefined as any, status(value: number) { this.code = value; return this; }, json(value: unknown) { this.payload = value; return this; }, setHeader() {} };
}
const query = (value: unknown) => ({ sort() { return this; }, select() { return this; }, lean: async () => value });

function mockCodeSourceLease(t: import('node:test').TestContext) {
  const row: any = { ...project(), lastCheckpointId: 'checkpoint-1700000000000', draftCheckpointRevision: 'baseline' };
  t.mock.method(projectModel.default, 'findOne', () => query({ ...row }) as any);
  t.mock.method(projectModel.default, 'findOneAndUpdate', (_filter: any, update: any) => {
    Object.assign(row, update.$set);
    return query({ ...row }) as any;
  });
  t.mock.method(projectModel.default, 'exists', async () => ({ _id: row._id }) as any);
  t.mock.method(projectModel.default, 'updateOne', async (_filter: any, update: any) => {
    Object.assign(row, update.$set);
    for (const key of Object.keys(update.$unset || {})) delete row[key];
    return { matchedCount: 1 } as any;
  });
  return row;
}

test('viewers and missing editor roles cannot reach the source write endpoint', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Viewer must not reach a runner'); });
  for (const role of ['viewer', undefined, 'none']) {
    const res = response();
    await controller.saveProjectFile({ project: project(), userProjectRole: role, body: {} } as any, res as any);
    assert.equal(res.code, 403);
  }
});

test('partially assigned, restoring, and draining runners cannot accept editor writes', async t => {
  const previous = process.env.RUNNER_POOL_V2;
  process.env.RUNNER_POOL_V2 = 'true';
  t.after(() => { process.env.RUNNER_POOL_V2 = previous; });
  t.mock.method(remote.RemoteExecutionService, 'getControlIdentity', async () => { throw Error('Unready runner must never receive a write'); });
  for (const runnerStatus of ['queued', 'allocating', 'restoring', 'draining', 'none', 'ready']) {
    const res = response();
    const row = { ...project(), runnerStatus, activeRunnerId: runnerStatus === 'ready' ? undefined : 'assigned-but-unready' };
    await controller.saveProjectFile({ project: row, userProjectRole: 'editor' } as any, res as any);
    assert.equal(res.code, 409, runnerStatus);
  }
});

test('editing sleeping or protected source never starts a runner', async t => {
  t.mock.method(remote.RemoteExecutionService, 'getControlIdentity', async () => { throw Error('Do not allocate a runner'); });
  const sleeping = response();
  await controller.saveProjectFile({ project: { ...project(), activeVitePodId: undefined }, userProjectRole: 'editor' } as any, sleeping as any);
  assert.equal(sleeping.code, 409);
  const protectedFile = response();
  await controller.saveProjectFile({ project: project(), userProjectRole: 'editor', body: { path: '.env', content: '', expectedContent: '' } } as any, protectedFile as any);
  assert.equal(protectedFile.code, 400);
});

test('manual saves cannot race an active agent and retain runner CAS conflicts', async t => {
  t.mock.method(models.Session, 'findOne', () => query({ _id: 'session' }) as any);
  engine.activeRequests.set('session', new AbortController());
  t.after(() => engine.activeRequests.delete('session'));
  const req = { project: project(), userProjectRole: 'editor', body: { path: 'src/App.tsx', content: 'new code', expectedContent: 'old code' } };
  const busy = response();
  await controller.saveProjectFile(req as any, busy as any);
  assert.equal(busy.code, 409);
  engine.activeRequests.delete('session');
  const row = mockCodeSourceLease(t);
  t.mock.method(remote.RemoteExecutionService, 'sourceState', async () => ({ revision: 'baseline', buildInputs: 'inputs' }));
  t.mock.method(remote.RemoteExecutionService, 'getControlIdentity', async () => ({ baseUrl: 'https://runner.test', headers: {} }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'This file changed.' }, { status: 409 }));
  const conflict = response();
  await controller.saveProjectFile(req as any, conflict as any);
  assert.equal(conflict.code, 409);
  assert.equal(row.runnerLastPromptAt, undefined, 'a conflict must not restart the idle timer');
  assert.equal(row.directCodeBatch, undefined, 'a conflict must not leave a history batch');
  assert.equal(engine.activeRequests.has('session'), false, 'a failed save must release its edit lock');
});

test('a successful runner save reports a failed checkpoint honestly and releases the chat lock', async t => {
  t.mock.method(models.Session, 'findOne', () => query({ _id: 'session' }) as any);
  t.mock.method(remote.RemoteExecutionService, 'getControlIdentity', async () => ({ baseUrl: 'https://runner.test', headers: {} }));
  const row = mockCodeSourceLease(t);
  let revision = 'baseline';
  t.mock.method(remote.RemoteExecutionService, 'sourceState', async () => ({ revision, buildInputs: 'inputs' }));
  t.mock.method(checkpoints.CheckpointService, 'createCheckpoint', async () => { throw Error('Checkpoint storage unavailable'); });
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: any) => {
    assert.deepEqual(JSON.parse(options.body), { path: 'src/App.tsx', content: 'saved code', expectedContent: 'old code' });
    revision = 'edited';
    return Response.json({ content: 'saved code' });
  });
  const res = response();
  await controller.saveProjectFile({ project: project(), userProjectRole: 'editor', body: { path: 'src/App.tsx', content: 'saved code', expectedContent: 'old code' } } as any, res as any);
  assert.equal(res.code, 200);
  assert.equal(res.payload.durable, false);
  assert.equal(res.payload.content, 'saved code');
  assert.ok(row.runnerLastPromptAt instanceof Date, 'an accepted Code save restarts the idle timer');
  assert.equal(row.directCodeBatch.changes[0].path, 'src/App.tsx', 'shutdown can recover the uncheckpointed edit');
  assert.equal(engine.activeRequests.has('session'), false);
});

test('diagnostics do not wake sleeping runners and cannot reuse a stale build failure', async t => {
  t.mock.method(remote.RemoteExecutionService, 'checkLiveProject', async () => ({ success: true, revision: 'latest', errors: [] }));
  const asleep = response();
  await controller.getProjectDiagnostics({ project: { ...project(), activeVitePodId: undefined } } as any, asleep as any);
  assert.equal(asleep.payload.status, 'sleeping');
  const repaired = response();
  await controller.getProjectDiagnostics({ project: { ...project(), draftBuildError: 'old error', draftBuildErrorRevision: 'older' } } as any, repaired as any);
  assert.equal(repaired.payload.status, 'healthy');
  assert.deepEqual(repaired.payload.errors, []);
});

test('a missing import offers repair only while the project is idle and clears after the file is fixed', async t => {
  let healthy = false;
  t.mock.method(models.Session, 'findOne', () => query({ _id: 'circuit-session' }) as any);
  t.mock.method(remote.RemoteExecutionService, 'checkLiveProject', async () => ({
    success: healthy, revision: healthy ? 'fixed' : 'editing', errors: healthy ? [] : ['Cannot resolve ./store.css'],
  }));
  async function diagnose() {
    const res = response();
    await controller.getProjectDiagnostics({ project: project() } as any, res as any);
    return res.payload;
  }
  engine.activeRequests.set('circuit-session', new AbortController());
  try { assert.deepEqual(await diagnose(), { status: 'checking', errors: [] }); }
  finally { engine.activeRequests.delete('circuit-session'); }
  assert.equal((await diagnose()).status, 'error');
  healthy = true;
  assert.deepEqual(await diagnose(), { status: 'healthy', revision: 'fixed', errors: [] });
});

test('a long background preview lease does not block checkpointing a stopped live draft', async t => {
  const row: any = { ...project(), previewSyncLeaseToken: 'ongoing-preview', previewSyncLeaseUntil: new Date(Date.now() + 600000) };
  let uploaded = 0;
  t.mock.method(projectModel.default, 'findOne', () => query(row) as any);
  t.mock.method(projectModel.default, 'findOneAndUpdate', (filter: any, update: any) => {
    assert.ok(filter.$or.every((clause: any) => Object.keys(clause).includes('draftSyncLeaseUntil')), 'source must acquire its own lease');
    Object.assign(row, update.$set);
    return query(row) as any;
  });
  t.mock.method(projectModel.default, 'exists', async () => ({ _id: row._id }) as any);
  t.mock.method(projectModel.default, 'updateOne', async (_filter: any, update: any) => {
    Object.assign(row, update.$set);
    for (const key of Object.keys(update.$unset || {})) delete row[key];
    return { matchedCount: 1 } as any;
  });
  t.mock.method(remote.RemoteExecutionService, 'sourceState', async () => ({ revision: 'saved-after-stop', buildInputs: 'inputs' }));
  t.mock.method(checkpoints.CheckpointService, 'createCheckpoint', async () => { uploaded++; return {} as any; });
  assert.equal((await drafts.persistProjectDraft(String(row.aiProjectId))).revision, 'saved-after-stop');
  assert.equal(uploaded, 1);
  assert.equal(row.draftCheckpointRevision, 'saved-after-stop');
  assert.equal(row.previewSyncLeaseToken, 'ongoing-preview');
  assert.equal(row.draftSyncLeaseToken, undefined);
});

test('a run title is tied to the checkpoint this save created and unchanged source keeps its prior title', async t => {
  const oldId = 'checkpoint-1700000000000';
  const newId = 'checkpoint-1700000000001';
  const row: any = { ...project(), lastCheckpointId: oldId };
  const labels: Array<[string, string]> = [];
  t.mock.method(projectModel.default, 'findOne', () => query(row) as any);
  t.mock.method(projectModel.default, 'findOneAndUpdate', (_filter: any, update: any) => {
    Object.assign(row, update.$set);
    return query(row) as any;
  });
  t.mock.method(projectModel.default, 'exists', async () => ({ _id: row._id }) as any);
  t.mock.method(projectModel.default, 'updateOne', async (filter: any, update: any) => {
    if (update.$set?.['checkpoints.$.title']) labels.push([filter['checkpoints.id'], update.$set['checkpoints.$.title']]);
    Object.assign(row, update.$set);
    for (const key of Object.keys(update.$unset || {})) delete row[key];
    return { matchedCount: 1 } as any;
  });
  t.mock.method(remote.RemoteExecutionService, 'sourceState', async () => ({ revision: 'updated-source', buildInputs: 'inputs' }));
  t.mock.method(checkpoints.CheckpointService, 'createCheckpoint', async () => {
    row.lastCheckpointId = newId;
    return { checkpointId: newId } as any;
  });

  const projectId = String(row.aiProjectId);
  assert.equal((await drafts.persistProjectDraft(projectId, 'session', 'Added recipe notes')).checkpointId, newId);
  assert.equal((await drafts.persistProjectDraft(projectId, 'session', 'Reviewed recipe notes')).checkpointId, newId);
  assert.deepEqual(labels, [[newId, 'Added recipe notes']]);
});

test('a ready runner alone cannot create the first successful preview', async t => {
  const lastCheckpointId = 'checkpoint-1700000000000';
  const starter = { ...project(), lastCheckpointId, checkpoints: [
    { id: lastCheckpointId, title: INITIAL_TEMPLATE_CHECKPOINT_TITLE, timestamp: new Date() },
  ], draftCheckpointRevision: 'starter', internalPreviewRevision: 'starter' };
  const read = t.mock.method(projectModel.default, 'findOne', () => query({ ...starter, hasSuccessfulBuild: false }) as any);
  const inspect = t.mock.method(remote.RemoteExecutionService, 'checkLiveProject', async () => {
    throw Error('Unbuilt starter files must not be verified in maintenance');
  });
  assert.equal(await drafts.refreshProjectDraft(project().aiProjectId), false);
  read.mock.mockImplementation(() => query(starter) as any);
  assert.equal(await drafts.refreshProjectDraft(project().aiProjectId), false);
  assert.equal(inspect.mock.callCount(), 0);
  assert.equal(hasBuiltProjectPreview(starter), false);
  assert.equal(hasBuiltProjectPreview({ ...starter, publishedUrl: 'https://published.test' }), true);
  assert.equal(hasBuiltProjectPreview({ ...starter, lastCheckpointId: 'checkpoint-1700000000001' }), true);
});

test('five-minute maintenance repeatedly skips unchanged source, including after a runner is reopened', async t => {
  const row: any = { ...project(), lastCheckpointId: 'checkpoint-1700000000000', draftCheckpointRevision: 'same-source',
    internalPreviewRevision: 'same-source', internalPreviewPath: 'saved-preview' };
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  t.mock.method(projectModel.default, 'findOne', () => query(row) as any);
  t.mock.method(projectModel.default, 'findOneAndUpdate', (_filter: any, update: any) => {
    Object.assign(row, update.$set); return query(row) as any;
  });
  t.mock.method(projectModel.default, 'updateOne', async (_filter: any, update: any) => {
    Object.assign(row, update.$set);
    for (const key of Object.keys(update.$unset || {})) delete row[key];
    return { matchedCount: 1 } as any;
  });
  t.mock.method(models.Session, 'findOne', () => query({ _id: 'session' }) as any);
  let comparisons = 0;
  t.mock.method(remote.RemoteExecutionService, 'sourceState', async () => {
    comparisons++; return { revision: 'same-source', buildInputs: 'inputs' };
  });
  t.mock.method(checkpoints.CheckpointService, 'createCheckpoint', async () => { throw Error('Unchanged source must not upload'); });
  t.mock.method(remote.RemoteExecutionService, 'checkLiveProject', async () => { throw Error('Unchanged preview must not rebuild'); });
  for (let tick = 0; tick < 12; tick++) {
    t.mock.timers.tick(drafts.DRAFT_SYNC_INTERVAL_MS);
    row.activeVitePodId = `reopened-${tick}`;
    assert.equal(await drafts.refreshProjectDraft(String(row.aiProjectId)), true);
    assert.equal(row.draftCheckpointRevision, 'same-source');
  }
  assert.equal(comparisons, 12);
});

test('a checkpoint reused by the low-level save does not replace its existing run title', async t => {
  const row: any = { ...project(), lastCheckpointId: 'checkpoint-1700000000000' };
  t.mock.method(projectModel.default, 'findOne', () => query(row) as any);
  t.mock.method(projectModel.default, 'findOneAndUpdate', (_filter: any, update: any) => {
    Object.assign(row, update.$set); return query(row) as any;
  });
  t.mock.method(projectModel.default, 'exists', async () => ({ _id: row._id }) as any);
  t.mock.method(projectModel.default, 'updateOne', async (_filter: any, update: any) => {
    assert.equal(update.$set?.['checkpoints.$.title'], undefined);
    Object.assign(row, update.$set); return { matchedCount: 1 } as any;
  });
  t.mock.method(remote.RemoteExecutionService, 'sourceState', async () => ({ revision: 'same-source', buildInputs: 'inputs' }));
  t.mock.method(checkpoints.CheckpointService, 'createCheckpoint', async () => ({ checkpointId: row.lastCheckpointId, reused: true }) as any);
  assert.equal((await drafts.persistProjectDraft(String(row.aiProjectId), 'session', 'New title')).checkpointId, row.lastCheckpointId);
});
