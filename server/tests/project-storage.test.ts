import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import test, { before, mock, type TestContext } from 'node:test';
import { Storage } from '@google-cloud/storage';
import * as tar from 'tar';
import mongoose from 'mongoose';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceSubscription from '../models/WorkspaceSubscription.mongoose.js';

// These tests exercise the real services with in-memory persistence. Import only
// after disabling every runtime which could start background cloud work.
async function loadDependencies() {
  Object.assign(process.env, {
    NODE_ENV: 'test', ROLE: 'prewarm_worker', REDIS_URI: '', BUMP_LOCAL_MODE: 'false',
    RUNNER_POOL_V2: 'false', GCP_BUCKET_NAME: 'storage-test-private',
    GCP_PUBLISHED_BUCKET_NAME: 'storage-test-published', PUBLISHED_DOMAIN: 'published.example.test',
    BUMPAI_ENVIRONMENT: 'dev',
  });
  const [project, usage, reservation, member, models, storage, restore, create, manage, publish, internal, remote, supabaseBinding, runRevision, reconciler, engine, projectQueries] = await Promise.all([
    import('../models/ProjectMetadata.mongoose.js'),
    import('../models/TokenUsage.mongoose.js'),
    import('../models/CreditReservation.mongoose.js'),
    import('../models/WorkspaceMember.mongoose.js'),
    import('../models.js'),
    import('../services/projectStorage.js'),
    import('../services/checkpoints/restoreArtifact.js'),
    import('../services/checkpoints/create.js'),
    import('../services/checkpoints/manage.js'),
    import('../services/PublishService.js'),
    import('../services/InternalPublishService.js'),
    import('../services/RemoteExecutionService.js'),
    import('../models/ProjectSupabaseBinding.mongoose.js'),
    import('../models/BuilderRunRevision.mongoose.js'),
    import('../services/runners/RunnerReconciler.js'),
    import('../ai-engine/index.js'),
    import('../controllers/projectQueries.js'),
  ]);
  return { ProjectMetadata: project.default, TokenUsage: usage.TokenUsage, CreditReservation: reservation.default,
    WorkspaceMember: member.default, ProjectSupabaseBinding: supabaseBinding.ProjectSupabaseBinding, BuilderRunRevision: runRevision.default,
    activeRequests: engine.activeRequests, publishProjectFromHttp: projectQueries.publishProject,
    ...models, ...storage, ...restore, ...create, ...manage, ...publish, ...internal, ...remote, ...reconciler };
}

let deps: Awaited<ReturnType<typeof loadDependencies>>;
before(async () => {
  // The imported request manager starts a housekeeping timer without exposing a
  // shutdown hook. Keep it from outliving this isolated service test process.
  const timers: ReturnType<typeof setInterval>[] = [];
  const originalSetInterval = globalThis.setInterval;
  const intervalMock = mock.method(globalThis, 'setInterval', ((...args: Parameters<typeof setInterval>) => {
    const timer = originalSetInterval(...args);
    timers.push(timer);
    return timer;
  }) as typeof setInterval);
  try { deps = await loadDependencies(); }
  finally { timers.forEach(clearInterval); intervalMock.mock.restore(); }
});

const PROJECT = 'project-under-test';
const OWNER = 'auth0|owner';
const EDITOR = 'auth0|removed-editor';
const CHECKPOINT = 'checkpoint-1789473600000';
const NEWER_CHECKPOINT = 'checkpoint-1789473660000';
const checkpointPrefix = (actor: string, checkpoint = CHECKPOINT) =>
  `checkpoints/user-${actor.replace(/\|/g, '_')}/project-${PROJECT}/${checkpoint}/`;
const projectPrefix = (actor: string) => `projects/user-${actor.replace(/\|/g, '_')}/project-${PROJECT}/`;

type RecordValue = Record<string, any>;
type StoredObject = { data: Buffer; metadata: RecordValue };

function cloudError(code: number) { return Object.assign(new Error(`Fake storage status ${code}`), { code }); }

class MemoryBucket {
  objects = new Map<string, StoredObject>();
  accesses: Array<{ operation: string; name: string }> = [];
  nextGeneration = 1000;
  activeMetadata = 0;
  maxActiveMetadata = 0;
  constructor(readonly name: string) {}

  put(name: string, data: Buffer | string, metadata: RecordValue = {}) {
    const bytes = Buffer.from(data);
    const object = { data: bytes, metadata: {
      generation: String(++this.nextGeneration), size: String(bytes.length),
      md5Hash: createHash('md5').update(bytes).digest('base64'),
      updated: '2026-09-15T12:00:00.000Z', ...metadata,
    } };
    this.objects.set(name, object);
    return object;
  }

  file(name: string, options: RecordValue = {}) { return new MemoryFile(this, name, options); }

  async getFiles({ prefix }: { prefix: string }) {
    assert.ok(prefix && prefix.includes(`/project-${PROJECT}/`), 'reads must target one known project prefix');
    this.accesses.push({ operation: 'list', name: prefix });
    return [[...this.objects.keys()].filter(name => name.startsWith(prefix)).map(name => this.file(name))];
  }

  async deleteFiles({ prefix }: { prefix: string }) {
    assert.ok(prefix && prefix !== '/', 'deletion must have a nonempty prefix');
    this.accesses.push({ operation: 'delete', name: prefix });
    for (const name of this.objects.keys()) if (name.startsWith(prefix)) this.objects.delete(name);
  }

  async upload(filename: string, options: RecordValue) {
    this.accesses.push({ operation: 'upload', name: options.destination });
    this.put(options.destination, await readFile(filename), options.metadata);
  }
}

class MemoryFile {
  constructor(readonly bucket: MemoryBucket, readonly name: string, readonly options: RecordValue) {}

  private read() {
    const value = this.bucket.objects.get(this.name);
    if (!value) throw cloudError(404);
    if (this.options.generation && this.options.generation !== value.metadata.generation) throw cloudError(412);
    return value;
  }

  async exists() {
    this.bucket.accesses.push({ operation: 'exists', name: this.name });
    return [this.bucket.objects.has(this.name)];
  }

  async getMetadata() {
    this.bucket.accesses.push({ operation: 'metadata', name: this.name });
    this.bucket.activeMetadata++;
    this.bucket.maxActiveMetadata = Math.max(this.bucket.maxActiveMetadata, this.bucket.activeMetadata);
    try { await Promise.resolve(); return [{ ...this.read().metadata }]; }
    finally { this.bucket.activeMetadata--; }
  }

  async download() {
    this.bucket.accesses.push({ operation: 'download', name: this.name });
    return [Buffer.from(this.read().data)];
  }

  async save(data: Buffer | string, options: RecordValue = {}) {
    if (options.preconditionOpts?.ifGenerationMatch === 0 && this.bucket.objects.has(this.name)) throw cloudError(412);
    this.bucket.accesses.push({ operation: 'save', name: this.name });
    this.bucket.put(this.name, data);
  }

  async copy(destination: MemoryFile, options: RecordValue = {}) {
    const source = this.read();
    if (options.preconditionOpts?.ifGenerationMatch === 0 && destination.bucket.objects.has(destination.name)) throw cloudError(412);
    this.bucket.accesses.push({ operation: 'copy', name: this.name });
    destination.bucket.put(destination.name, source.data);
    return [destination];
  }

  createWriteStream() {
    const chunks: Buffer[] = [];
    return new Writable({
      write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); },
      final: done => { this.bucket.put(this.name, Buffer.concat(chunks)); done(); },
    });
  }

  async setMetadata(metadata: RecordValue) { Object.assign(this.read().metadata, metadata); }
}

function query(run: () => any) {
  const result: RecordValue = {
    lean: async () => structuredClone(await run()),
    then: (resolve: any, reject: any) => Promise.resolve().then(run).then(resolve, reject),
  };
  for (const method of ['select', 'sort', 'limit', 'session', 'maxTimeMS', 'option']) result[method] = () => result;
  return result;
}

function setup(t: TestContext, overrides: RecordValue = {}) {
  const project: RecordValue = {
    _id: 'metadata-under-test', aiProjectId: PROJECT, userId: OWNER, creatorId: OWNER,
    workspaceId: 'workspace-under-test', sharedWith: [], checkpoints: [], hasSuccessfulBuild: true, ...overrides,
  };
  const privateBucket = new MemoryBucket('storage-test-private');
  const publishedBucket = new MemoryBucket('storage-test-published');
  const updates: Array<{ filter: RecordValue; update: RecordValue; matched: boolean }> = [];
  const history = [{ role: 'user', content: 'Keep the editor’s work and conversation.' }];
  const state = { usage: [] as string[], reservations: [] as string[], members: [] as string[], beforeUpdate: null as null | ((filter: RecordValue) => void) };
  const aggregateQueries: Array<{ source: string; pipeline: RecordValue[]; options?: RecordValue }> = [];
  const mock = (object: any, method: string, implementation: (...args: any[]) => any) => t.mock.method(object, method, implementation);
  mock(deps.BuilderRunRevision, 'exists', async () => null);
  mock(deps.ProjectMetadata, 'countDocuments', () => query(() => 0));
  mock(mongoose.connection, 'transaction', (fn) => fn({}));
  mock(Workspace, 'updateOne', async () => ({ matchedCount: 1 }));
  mock(deps.BuilderRunRevision, 'updateMany', async () => ({ matchedCount: 0 }));

  function matches(filter: RecordValue): boolean {
    return Object.entries(filter).every(([key, value]) => {
      if (key === '$or') return value.some((clause: RecordValue) => matches(clause));
      if (key === 'checkpoints.id') return project.checkpoints.some((checkpoint: RecordValue) => checkpoint.id === value);
      if (value && typeof value === 'object' && '$exists' in value) return (project[key] !== undefined) === value.$exists;
      if (value && typeof value === 'object' && '$ne' in value) return project[key] !== value.$ne;
      if (value && typeof value === 'object' && '$nin' in value) return !value.$nin.includes(project[key]);
      return value === null ? project[key] == null : project[key] === value;
    });
  }

  function applyUpdate(filter: RecordValue, update: RecordValue) {
    state.beforeUpdate?.(filter);
    const matched = matches(filter);
    updates.push({ filter: structuredClone(filter), update: structuredClone(update), matched });
    if (!matched) return null;
    for (const [key, value] of Object.entries(update.$set || {})) {
      if (key.startsWith('checkpoints.$.')) {
        const checkpoint = project.checkpoints.find((entry: RecordValue) => entry.id === filter['checkpoints.id']);
        checkpoint[key.slice('checkpoints.$.'.length)] = value;
      } else project[key] = value;
    }
    if (update.$push?.checkpoints) project.checkpoints.push(structuredClone(update.$push.checkpoints));
    for (const [key, value] of Object.entries(update)) if (!key.startsWith('$')) project[key] = value;
    return project;
  }

  mock(Storage.prototype, 'bucket', (name: string) => {
    assert.ok(name === privateBucket.name || name === publishedBucket.name, 'unexpected bucket access');
    return name === privateBucket.name ? privateBucket : publishedBucket;
  });
  mock(deps.ProjectMetadata, 'findOne', (filter: RecordValue) => query(() => matches(filter) ? project : null));
  // These storage fixtures represent apps without a Supabase connection. Keep
  // the real build/publication preflight running against that persisted state.
  mock(deps.ProjectSupabaseBinding, 'findOne', (filter: RecordValue) => {
    assert.equal(filter.projectId, project._id);
    assert.equal(filter.workspaceId, project.workspaceId);
    return query(() => null);
  });
  mock(deps.ProjectMetadata, 'updateOne', async (filter: RecordValue, update: RecordValue) => {
    const matchedCount = applyUpdate(filter, update) ? 1 : 0;
    return { matchedCount, modifiedCount: matchedCount };
  });
  mock(deps.ProjectMetadata, 'findOneAndUpdate', (filter: RecordValue, update: RecordValue) => query(() => applyUpdate(filter, update)));
  for (const [model, source, actors] of [
    [deps.TokenUsage, 'usage', () => state.usage],
    [deps.CreditReservation, 'reservations', () => state.reservations],
  ] as const) {
    mock(model, 'aggregate', (pipeline: RecordValue[]) => {
      const recorded = { source, pipeline, options: undefined as RecordValue | undefined };
      aggregateQueries.push(recorded);
      return { option: (options: RecordValue) => { recorded.options = options; return Promise.resolve(actors().map(_id => ({ _id }))); } };
    });
    for (const method of ['create', 'updateOne', 'findOneAndUpdate', 'deleteMany']) {
      mock(model, method, () => { throw new Error(`Storage repair must not mutate ${source} billing records`); });
    }
  }
  mock(deps.WorkspaceMember, 'find', () => query(() => state.members.map(userId => ({ userId }))));
  mock(deps.Session, 'findById', () => query(() => ({ chatHistory: history })));
  mock(deps.Session, 'findOne', () => query(() => null));
  mock(deps.RemoteExecutionService, 'getControlIdentity', async () => ({ baseUrl: 'https://runner.example.test', headers: { 'x-test-runner': 'identity' }, runnerId: 'runner-1', leaseVersion: 7 }));
  mock(deps.RemoteExecutionService, 'exec', async () => ({ success: true, stdout: '', stderr: '' }));
  mock(deps.RemoteExecutionService, 'sourceState', async () => ({ revision: 'source-under-test', buildInputs: 'inputs' }));
  // No generated Data source is present in these storage-only fixtures.
  mock(deps.RemoteExecutionService, 'listFiles', async () => []);
  mock(deps.RemoteExecutionService, 'writeFile', async () => {});
  mock(globalThis, 'fetch', async () => { throw new Error('Unexpected network request'); });
  return { project, privateBucket, publishedBucket, state, updates, history, aggregateQueries, mock };
}

function seedCheckpoint(bucket: MemoryBucket, actor: string, options: RecordValue = {}) {
  const prefix = checkpointPrefix(actor, options.checkpointId || CHECKPOINT);
  const objectPath = `${prefix}project.tar.gz`;
  const artifact = bucket.put(objectPath, 'immutable editor source archive', options.metadata);
  const manifest = {
    schemaVersion: 1, projectId: PROJECT, checkpointId: options.checkpointId || CHECKPOINT,
    artifact: { bucket: bucket.name, object: objectPath, generation: artifact.metadata.generation,
      checksum: `md5=${artifact.metadata.md5Hash}`, sizeBytes: Number(artifact.metadata.size) },
    ...options.manifest,
  };
  bucket.put(`${prefix}manifest.json`, JSON.stringify(manifest));
  bucket.put(`${prefix}chat_history.json`, JSON.stringify([{ role: 'user', content: 'Legacy conversation' }]));
  return { prefix, artifact, manifest };
}

test('a removed editor checkpoint is discovered from billing history and migrated without losing history or manifest verification', async t => {
  const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000) }], lastCheckpointId: CHECKPOINT });
  h.state.usage = [EDITOR];
  const original = seedCheckpoint(h.privateBucket, EDITOR);
  h.project.checkpointGeneration = original.artifact.metadata.generation;
  const migrated = await deps.getVerifiedRestoreArtifact(OWNER, PROJECT, CHECKPOINT);
  assert.equal(migrated.storageUserId, OWNER);
  assert.equal(migrated.objectPath, `${checkpointPrefix(OWNER)}project.tar.gz`);
  assert.notEqual(migrated.generation, original.artifact.metadata.generation);
  assert.equal(h.project.checkpointGeneration, migrated.generation);
  assert.equal(h.project.checkpointStorageUserId, OWNER);
  assert.equal(h.project.checkpoints[0].legacyStorageUserId, EDITOR);
  assert.deepEqual(h.privateBucket.objects.get(`${checkpointPrefix(OWNER)}chat_history.json`)?.data,
    h.privateBucket.objects.get(`${original.prefix}chat_history.json`)?.data);
  const manifest = JSON.parse(h.privateBucket.objects.get(`${checkpointPrefix(OWNER)}manifest.json`)!.data.toString());
  assert.equal(manifest.artifact.object, migrated.objectPath);
  assert.equal(manifest.artifact.generation, migrated.generation);
  assert.equal(manifest.artifact.checksum, original.manifest.artifact.checksum);
  assert.ok(h.privateBucket.objects.has(`${original.prefix}project.tar.gz`), 'legacy source remains available');
  const generationBeforeRetry = h.privateBucket.nextGeneration;
  assert.deepEqual(await deps.getVerifiedRestoreArtifact(EDITOR, PROJECT, CHECKPOINT), migrated);
  assert.equal(h.privateBucket.nextGeneration, generationBeforeRetry, 'retry must not rewrite immutable artifacts');
  assert.equal(h.privateBucket.accesses.filter(access => access.operation === 'list').length, 0);
  assert.deepEqual(h.project.sharedWith, [], 'removed editor is not granted new access by repair');
  assert.equal(h.project.userId, OWNER);
  const usageQuery = h.aggregateQueries.find(entry => entry.source === 'usage')!;
  assert.deepEqual(usageQuery.pipeline[0], { $match: { projectId: { $in: [h.project._id, PROJECT] } } });
  assert.deepEqual(usageQuery.pipeline.at(-1), { $limit: deps.MAX_LEGACY_STORAGE_ACTORS + 1 });
  assert.deepEqual(usageQuery.options, { maxTimeMS: 3000 });
});

test('legacy migration cannot overwrite a checkpoint pointer advanced by a concurrent writer', async t => {
  const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: EDITOR }], lastCheckpointId: CHECKPOINT });
  const original = seedCheckpoint(h.privateBucket, EDITOR);
  h.project.checkpointGeneration = original.artifact.metadata.generation;
  h.state.beforeUpdate = filter => {
    if (filter.lastCheckpointId) {
      h.project.lastCheckpointId = NEWER_CHECKPOINT;
      h.project.checkpointGeneration = '999999';
      h.project.checkpointStorageUserId = OWNER;
    }
  };
  await deps.getVerifiedRestoreArtifact(EDITOR, PROJECT, CHECKPOINT);
  assert.equal(h.project.lastCheckpointId, NEWER_CHECKPOINT);
  assert.equal(h.project.checkpointGeneration, '999999');
  const pointerWrite = h.updates.find(entry => entry.filter.lastCheckpointId)!;
  assert.equal(pointerWrite.filter.checkpointGeneration, original.artifact.metadata.generation);
  assert.equal(pointerWrite.matched, false);
  assert.equal(h.project.checkpoints[0].storageUserId, OWNER, 'historical checkpoint can still be preserved');
});

test('retry repairs a migration interrupted after canonical manifest publication but before the database pointer update', async t => {
  const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: EDITOR }], lastCheckpointId: CHECKPOINT });
  const original = seedCheckpoint(h.privateBucket, EDITOR);
  h.project.checkpointGeneration = original.artifact.metadata.generation;
  h.project.checkpointChecksum = original.manifest.artifact.checksum;
  h.project.checkpointSizeBytes = original.manifest.artifact.sizeBytes;
  let interrupted = false;
  h.state.beforeUpdate = filter => {
    if (filter.lastCheckpointId) { interrupted = true; throw new Error('Simulated database interruption'); }
  };
  await assert.rejects(deps.getVerifiedRestoreArtifact(EDITOR, PROJECT, CHECKPOINT), /Simulated database interruption/);
  assert.equal(interrupted, true);
  assert.equal(h.project.checkpointGeneration, original.artifact.metadata.generation);
  assert.ok(h.privateBucket.objects.has(`${checkpointPrefix(OWNER)}chat_history.json`));
  assert.ok(h.privateBucket.objects.has(`${checkpointPrefix(OWNER)}manifest.json`));
  const generationBeforeRetry = h.privateBucket.nextGeneration;
  h.state.beforeUpdate = null;
  const recovered = await deps.getVerifiedRestoreArtifact(EDITOR, PROJECT, CHECKPOINT);
  assert.equal(h.project.checkpointStorageUserId, OWNER);
  assert.equal(h.project.checkpointGeneration, recovered.generation);
  assert.equal(h.project.checkpointManifestGeneration, recovered.manifestGeneration);
  assert.equal(h.privateBucket.nextGeneration, generationBeforeRetry, 'retry reuses the verified archive and manifest');
  assert.equal(h.updates.at(-1)?.filter.checkpointGeneration, original.artifact.metadata.generation);
});

test('a verified checkpoint storage hint resolves without relying on historical billing queries', async t => {
  const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: EDITOR }] });
  seedCheckpoint(h.privateBucket, EDITOR);
  h.mock(deps.TokenUsage, 'aggregate', () => { throw new Error('Historical usage query is unavailable'); });
  h.mock(deps.CreditReservation, 'aggregate', () => { throw new Error('Historical reservations query is unavailable'); });
  const artifact = await deps.getVerifiedRestoreArtifact(OWNER, PROJECT, CHECKPOINT);
  assert.equal(artifact.storageUserId, OWNER);
  assert.equal(artifact.objectPath, `${checkpointPrefix(OWNER)}project.tar.gz`);
  assert.equal(h.aggregateQueries.length, 0);
});

test('a malformed storage hint is rejected before accessing its object path', async t => {
  const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: '../another-owner' }] });
  await assert.rejects(deps.getVerifiedRestoreArtifact(OWNER, PROJECT, CHECKPOINT), /storage identity is invalid/);
  assert.ok(h.privateBucket.accesses.every(access => access.name.startsWith(checkpointPrefix(OWNER))));
  assert.equal(h.aggregateQueries.length, 0);
  assert.equal(h.updates.length, 0);
});

for (const corruption of ['invalid JSON', 'wrong project', 'wrong generation', 'wrong checksum']) {
  test(`legacy checkpoint rejects ${corruption} before copying any artifact`, async t => {
    const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: EDITOR }] });
    const seeded = seedCheckpoint(h.privateBucket, EDITOR);
    if (corruption === 'wrong project') seeded.manifest.projectId = 'another-project';
    if (corruption === 'wrong generation') seeded.manifest.artifact.generation = '999999';
    if (corruption === 'wrong checksum') seeded.manifest.artifact.checksum = 'md5=wrong';
    h.privateBucket.put(`${seeded.prefix}manifest.json`, corruption === 'invalid JSON' ? '{broken' : JSON.stringify(seeded.manifest));
    await assert.rejects(deps.getVerifiedRestoreArtifact(OWNER, PROJECT, CHECKPOINT), /manifest (is invalid|does not match)/);
    assert.equal(h.privateBucket.accesses.filter(access => access.operation === 'copy').length, 0);
    assert.equal(h.updates.length, 0);
  });
}

test('a legacy latest artifact with a different generation cannot replace the selected checkpoint', async t => {
  const h = setup(t, { checkpoints: [{ id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: EDITOR }],
    lastCheckpointId: CHECKPOINT, checkpointGeneration: '999999' });
  seedCheckpoint(h.privateBucket, EDITOR);
  await assert.rejects(deps.getVerifiedRestoreArtifact(OWNER, PROJECT, CHECKPOINT), /unavailable/);
  assert.equal(h.updates.length, 0);
  assert.equal(h.project.checkpointGeneration, '999999');
});

test('checkpoint listing includes mixed-owner metadata in order without scanning storage', async t => {
  const h = setup(t, { checkpoints: [
    { id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: OWNER },
    { id: NEWER_CHECKPOINT, timestamp: new Date(1789473660000), storageUserId: EDITOR },
    { id: '../invalid', timestamp: new Date(1789473600000) },
  ] });
  const checkpoints = await deps.listCheckpoints(EDITOR, PROJECT);
  assert.deepEqual(checkpoints.map(({ id, name }) => [id, name]), [
    [NEWER_CHECKPOINT, 'Saved checkpoint'],
    [CHECKPOINT, 'Default template (no app built)'],
  ]);
  assert.equal(h.privateBucket.accesses.length, 0);
});

test('the selected recovery checkpoint cannot be deleted underneath the saved source pointer', async t => {
  const h = setup(t, { lastCheckpointId: NEWER_CHECKPOINT, checkpoints: [
    { id: CHECKPOINT, timestamp: new Date(1789473600000), storageUserId: OWNER },
    { id: NEWER_CHECKPOINT, timestamp: new Date(1789473660000), storageUserId: OWNER },
  ] });
  h.mock(console, 'error', () => {});
  await assert.rejects(deps.deleteCheckpoint(OWNER, PROJECT, NEWER_CHECKPOINT), /current recovery checkpoint/);
  assert.equal(h.privateBucket.accesses.length, 0);
  assert.equal(h.updates.length, 0);
});

test('legacy actor discovery fails closed at its bound without bucket scans', async t => {
  const h = setup(t);
  h.state.usage = Array.from({ length: deps.MAX_LEGACY_STORAGE_ACTORS }, (_, index) => `auth0|historical-${index}`);
  await assert.rejects(deps.resolveInternalPreviewPrefix(PROJECT, h.privateBucket as never), /too many candidate owners/);
  assert.equal(h.privateBucket.accesses.length, 0);
  assert.equal(h.updates.length, 0);
});

test('publishing selects one newest legacy preview tree even when a stale owner preview exists', async t => {
  const h = setup(t);
  h.state.usage = [EDITOR, ...Array.from({ length: 20 }, (_, index) => `auth0|other-${index}`)];
  const ownerPrefix = `${projectPrefix(OWNER)}preview/`;
  const editorPrefix = `${projectPrefix(EDITOR)}preview/`;
  h.privateBucket.put(`${ownerPrefix}index.html`, '<script src="stale-owner.js"></script>', { updated: '2026-09-14T12:00:00Z' });
  h.privateBucket.put(`${ownerPrefix}stale-owner.js`, 'stale owner build');
  h.privateBucket.put(`${editorPrefix}index.html`, '<script src="assets/editor.js"></script>', { updated: '2026-09-15T12:00:00Z' });
  h.privateBucket.put(`${editorPrefix}assets/editor.js`, 'latest editor build');
  h.publishedBucket.put('project-demo/obsolete.js', 'obsolete deployed build');
  assert.equal(await deps.PublishService.publishProject(PROJECT, OWNER, 'demo'), 'https://demo.published.example.test');
  assert.deepEqual([...h.publishedBucket.objects.keys()].sort(), ['project-demo/assets/editor.js', 'project-demo/index.html']);
  assert.equal(h.publishedBucket.objects.get('project-demo/assets/editor.js')?.data.toString(), 'latest editor build');
  assert.deepEqual(h.privateBucket.accesses.filter(access => access.operation === 'list'), [{ operation: 'list', name: editorPrefix }]);
  assert.ok(h.privateBucket.maxActiveMetadata <= 8, 'historical metadata discovery has bounded concurrency');
  assert.equal(h.project.internalPreviewStorageUserId, EDITOR);
});

test('a full Free workspace gets an actionable publish error before any files are copied', async t => {
  const h = setup(t);
  h.mock(deps.ProjectMetadata, 'countDocuments', (filter) => {
    assert.equal(filter.workspaceId, h.project.workspaceId);
    return query(() => 5);
  });
  h.mock(WorkspaceSubscription, 'exists', () => query(() => null));
  const response = {
    statusCode: 200, body: {} as RecordValue,
    status(code: number) { this.statusCode = code; return this; },
    json(body: RecordValue) { this.body = body; return this; },
  };
  await deps.publishProjectFromHttp({ userId: OWNER, project: h.project, body: { publishedSubdomain: 'sixth' } } as never, response as never);
  assert.equal(response.statusCode, 403);
  assert.equal(response.body.fields.code, 'PUBLISHED_SITE_LIMIT');
  assert.match(response.body.error, /Unpublish.*upgrade/);
  assert.deepEqual(h.publishedBucket.accesses, []);
});

test('manual publish conflicts with an active Builder run and holds its lock through the public copy when retried', async t => {
  const h = setup(t);
  const sessionId = 'session-under-test';
  h.mock(deps.Session, 'findOne', () => query(() => ({ _id: sessionId })));
  h.privateBucket.put(`${projectPrefix(OWNER)}preview/index.html`, 'verified draft');
  h.publishedBucket.put('project-demo/index.html', 'live build');

  const request = { userId: OWNER, project: h.project, body: { publishedSubdomain: 'demo' } };
  const response = {
    statusCode: 200,
    body: {} as RecordValue,
    status(code: number) { this.statusCode = code; return this; },
    json(body: RecordValue) { this.body = body; return this; },
  };
  const publish = () => deps.publishProjectFromHttp(request as never, response as never);
  const agent = new AbortController();
  deps.activeRequests.set(sessionId, agent);
  try {
    await publish();
    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, 'PUBLISH_BUSY');
    assert.match(response.body.error, /once the current work finishes/);
    assert.equal(deps.activeRequests.get(sessionId), agent);
    assert.deepEqual(h.privateBucket.accesses, []);
    assert.deepEqual(h.publishedBucket.accesses, []);
    assert.equal(h.publishedBucket.objects.get('project-demo/index.html')?.data.toString(), 'live build');
  } finally {
    deps.activeRequests.delete(sessionId);
  }

  const copy = MemoryFile.prototype.copy;
  h.mock(MemoryFile.prototype, 'copy', async function(this: MemoryFile, destination: MemoryFile) {
    assert.ok(deps.activeRequests.has(sessionId), 'the session stays locked while copying the public build');
    return copy.call(this, destination);
  });
  response.statusCode = 200;
  await publish();
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.publishedUrl, 'https://demo.published.example.test');
  assert.equal(h.publishedBucket.objects.get('project-demo/index.html')?.data.toString(), 'verified draft');
  assert.equal(deps.activeRequests.has(sessionId), false);
});

test('a concurrent successful preview writer wins over legacy preview discovery', async t => {
  const h = setup(t);
  h.state.usage = [EDITOR];
  h.privateBucket.put(`${projectPrefix(EDITOR)}preview/index.html`, 'legacy editor build');
  h.state.beforeUpdate = filter => { if (filter.$or) h.project.internalPreviewStorageUserId = OWNER; };
  assert.equal(await deps.resolveInternalPreviewPrefix(PROJECT, h.privateBucket as never), `${projectPrefix(OWNER)}preview/`);
  assert.equal(h.project.internalPreviewStorageUserId, OWNER);
  assert.equal(h.updates[0].matched, false);
});

for (const actor of [OWNER, EDITOR]) {
  test(`checkpoint creation by ${actor === OWNER ? 'owner' : 'editor'} writes archive, manifest, history, and pointer under the project owner`, async t => {
    const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
    h.mock(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      assert.match(url, /^https:\/\/runner\.example\.test\/_agent\/download\?path=\/tmp\/checkpoint-[a-f0-9-]{36}\.tar\.gz$/);
      assert.deepEqual(options.headers, { 'x-test-runner': 'identity' });
      return new Response(Buffer.from('runner source archive'));
    });
    const checkpoint = await deps.createCheckpoint(actor, 'metadata-under-test', PROJECT, 'session-under-test');
    const canonicalCheckpointPrefix = checkpointPrefix(OWNER, checkpoint.checkpointId);
    assert.equal(checkpoint.objectPath, `${canonicalCheckpointPrefix}project.tar.gz`);
    assert.deepEqual([...h.privateBucket.objects.keys()].sort(), [
      `${canonicalCheckpointPrefix}chat_history.json`, `${canonicalCheckpointPrefix}manifest.json`,
      `${canonicalCheckpointPrefix}project.tar.gz`, `${projectPrefix(OWNER)}project.tar.gz`,
    ].sort());
    assert.deepEqual(JSON.parse(h.privateBucket.objects.get(`${canonicalCheckpointPrefix}chat_history.json`)!.data.toString()), h.history);
    assert.equal(h.project.checkpointStorageUserId, OWNER);
    assert.equal(h.project.checkpoints[0].storageUserId, OWNER);
    assert.equal(h.project.checkpointGeneration, checkpoint.generation);
    assert.equal(h.project.draftCheckpointRevision, 'source-under-test');
    assert.equal(h.updates[0].filter.activeRunnerId, 'runner-1');
    assert.equal(h.updates[0].filter.runnerLeaseVersion, 7);
    assert.equal(h.aggregateQueries.length, 0, 'new writes do not inspect or change actor billing');
    assert.equal(h.project.userId, OWNER);
  });
}

test('unchanged shutdown and reopened runner reuse a verified checkpoint without new objects or history entries', async t => {
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  let uploads = 0, archives = 0;
  h.mock(deps.RemoteExecutionService, 'exec', async (_project: string, command: string) => {
    if (command.startsWith('tar ')) archives++;
    return { success: true, stdout: '', stderr: '' };
  });
  h.mock(globalThis, 'fetch', async () => { uploads++; return new Response('saved source'); });
  const initial = await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
  const objects = [...h.privateBucket.objects.keys()];
  const originalTimestamp = h.project.checkpoints[0].timestamp;
  for (let cycle = 0; cycle < 5; cycle++) {
    t.mock.timers.tick(30 * 60_000);
    const drainStartedAt = new Date();
    // DRAINING still has its original identity fence; a reopened runner has a new one.
    h.project.runnerStatus = 'draining';
    const saved = await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
    assert.equal(saved.checkpointId, initial.checkpointId);
    assert.equal(saved.reused, true);
    assert.ok(h.project.lastCheckpointAt >= drainStartedAt, 'shutdown has fresh verification evidence');
    h.project.activeRunnerId = `reopened-${cycle}`;
    h.project.runnerLeaseVersion++;
    h.mock(deps.RemoteExecutionService, 'getControlIdentity', async () => ({ baseUrl: 'https://runner.example.test', headers: {},
      runnerId: h.project.activeRunnerId, leaseVersion: h.project.runnerLeaseVersion }));
    assert.equal((await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT)).reused, true);
  }
  assert.equal(uploads, 1);
  assert.equal(archives, 1);
  assert.equal(h.project.checkpoints.length, 1);
  assert.equal(h.project.checkpoints[0].timestamp, originalTimestamp, 'version creation date is not rewritten');
  assert.equal(h.project.draftCheckpointRevision, 'source-under-test');
  assert.deepEqual([...h.privateBucket.objects.keys()], objects);
});

test('a real source edit creates one new checkpoint and keeps the new revision across shutdown', async t => {
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  let revision = 'old-source', uploads = 0;
  h.mock(deps.RemoteExecutionService, 'sourceState', async () => ({ revision, buildInputs: 'inputs' }));
  h.mock(globalThis, 'fetch', async () => { uploads++; return new Response(revision); });
  const before = await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
  revision = 'edited-source';
  t.mock.timers.tick(1);
  const after = await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
  assert.notEqual(after.checkpointId, before.checkpointId);
  assert.equal(h.project.draftCheckpointRevision, revision);
  assert.equal((await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT)).checkpointId, after.checkpointId);
  assert.equal(h.project.checkpoints.length, 2);
  assert.equal(uploads, 2);
});

test('a missing recovery archive cannot be reused just because its source revision matches', async t => {
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  h.mock(globalThis, 'fetch', async () => new Response('saved source'));
  const saved = await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
  h.privateBucket.objects.delete(saved.objectPath);
  const verifiedAt = h.project.lastCheckpointAt;
  await assert.rejects(deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT), /artifact is unavailable/);
  assert.equal(h.project.lastCheckpointAt, verifiedAt);
  assert.equal(h.project.checkpoints.length, 1);
});

test('a source write during archive upload leaves the existing recovery pointer and revision untouched', async t => {
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7,
    lastCheckpointId: CHECKPOINT, draftCheckpointRevision: 'saved-source' });
  let revision = 'new-source';
  h.mock(deps.RemoteExecutionService, 'sourceState', async () => ({ revision, buildInputs: 'inputs' }));
  h.mock(globalThis, 'fetch', async () => { revision = 'even-newer-source'; return new Response('partial snapshot'); });
  await assert.rejects(deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT), /Source changed/);
  assert.equal(h.project.lastCheckpointId, CHECKPOINT);
  assert.equal(h.project.draftCheckpointRevision, 'saved-source');
  assert.equal(h.project.checkpoints.length, 0);
});

test('production disconnect drain checks source again and terminates only after fresh artifact verification', async t => {
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  h.mock(globalThis, 'fetch', async () => new Response('saved source'));
  const saved = await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
  t.mock.timers.tick(10 * 60_000);
  const runner = { runnerId: 'runner-1', projectId: h.project._id, drainStartedAt: new Date(), terminationReason: 'no-editors' };
  h.mock(deps.ProjectMetadata, 'findById', () => query(() => h.project));
  let fenced = false, terminated = 0;
  const provisioner = {
    async setTrafficAllowed(_id: string, allowed: boolean) { assert.equal(allowed, false); fenced = true; return true; },
    async terminateCheckpointedRunner(_id: string, checkpoint: any, _reason: string, requirePostDrain: boolean) {
      assert.equal(fenced, true);
      assert.equal(requirePostDrain, true, 'reuse must not bypass the termination safety guard');
      assert.ok(h.project.lastCheckpointAt >= runner.drainStartedAt);
      assert.equal(checkpoint.checkpointId, saved.checkpointId);
      assert.equal(checkpoint.reused, true);
      terminated++;
      return { sessionId: '', requestId: 'request', state: 'none' };
    },
  };
  const reconciler: any = new deps.RunnerReconciler('prod', {} as never, provisioner as never, {} as never);
  h.mock(reconciler, 'assertLeader', () => {});
  await reconciler.finishCheckpointedDrain(runner);
  assert.equal(terminated, 1);
  assert.equal(h.project.checkpoints.length, 1);
  h.privateBucket.objects.delete(saved.objectPath);
  await assert.rejects(reconciler.finishCheckpointedDrain(runner), /artifact is unavailable/);
  assert.equal(terminated, 1, 'missing source recovery must keep the runner alive');
});

test('a runner lease change during reuse cannot authorize shutdown of the replacement runner', async t => {
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  h.mock(globalThis, 'fetch', async () => new Response('saved source'));
  await deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT);
  h.state.beforeUpdate = filter => {
    if (filter.draftCheckpointRevision) h.project.runnerLeaseVersion++;
  };
  await assert.rejects(deps.createCheckpoint(OWNER, 'metadata-under-test', PROJECT), /reuse lost its project runner fence/);
  assert.equal(h.project.checkpoints.length, 1);
});

async function previewArchive(t: TestContext): Promise<Buffer> {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'project-storage-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const input = path.join(temp, 'input');
  await mkdir(path.join(input, 'assets'), { recursive: true });
  await writeFile(path.join(input, 'index.html'), '<script src="assets/new.js"></script>');
  await writeFile(path.join(input, 'assets/new.js'), 'new canonical build');
  const archivePath = path.join(temp, 'dist.tar.gz');
  await tar.c({ gzip: true, cwd: input, file: archivePath }, ['index.html', 'assets']);
  return readFile(archivePath);
}

test('an editor internal build atomically selects a complete owner preview and preserves the previous tree', async t => {
  const h = setup(t, { internalPreviewStorageUserId: EDITOR, activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  const archive = await previewArchive(t);
  h.mock(globalThis, 'fetch', async (url: string) => {
    if (url === 'https://runner.example.test/_agent/build/publish') return Response.json({ success: true });
    assert.equal(url, 'https://runner.example.test/_agent/download?path=/tmp/dist.tar.gz');
    return new Response(new Uint8Array(archive));
  });
  h.privateBucket.put(`${projectPrefix(EDITOR)}preview/index.html`, 'preserved historical editor build');
  assert.equal(await deps.InternalPublishService.publishInternal(PROJECT, EDITOR), true);
  const prefix = h.project.internalPreviewPath;
  assert.match(prefix, new RegExp(`^${projectPrefix(OWNER)}preview/versions/[a-f0-9-]{36}/$`));
  assert.equal(h.project.internalPreviewStorageUserId, OWNER);
  assert.equal(h.privateBucket.objects.get(`${prefix}assets/new.js`)?.data.toString(), 'new canonical build');
  assert.ok(h.privateBucket.objects.has(`${projectPrefix(EDITOR)}preview/index.html`));
  assert.deepEqual(h.privateBucket.accesses.filter(access => access.operation === 'upload').map(access => access.name).sort(), [
    `${prefix}assets/new.js`, `${prefix}bump-backend.json`, `${prefix}index.html`,
  ]);
  assert.equal(JSON.parse(h.privateBucket.objects.get(`${prefix}bump-backend.json`)!.data.toString()), null);
  assert.equal(await deps.resolveInternalPreviewPrefix(PROJECT, h.privateBucket as never), prefix);
  assert.equal(h.updates.at(-1)?.update.$set.internalPreviewStorageUserId, OWNER);
  assert.equal(h.aggregateQueries.length, 0);
});

test('an internal build reports failure when its storage pointer cannot be persisted', async t => {
  const h = setup(t, { internalPreviewStorageUserId: EDITOR });
  h.privateBucket.put(`${projectPrefix(EDITOR)}preview/index.html`, 'last working preview');
  const archive = await previewArchive(t);
  h.mock(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/_agent/build/publish')) return Response.json({ success: true });
    assert.equal(url, 'https://runner.example.test/_agent/download?path=/tmp/dist.tar.gz');
    return new Response(new Uint8Array(archive));
  });
  h.mock(deps.ProjectMetadata, 'updateOne', async (filter: RecordValue, update: RecordValue) => {
    assert.equal(filter.aiProjectId, PROJECT);
    assert.equal(update.$set.internalPreviewStorageUserId, OWNER);
    return { matchedCount: 0, modifiedCount: 0 };
  });
  const errors: string[] = [];
  h.mock(console, 'error', (...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
  assert.equal(await deps.InternalPublishService.publishInternal(PROJECT, EDITOR), false);
  assert.equal(h.privateBucket.objects.size, 1, 'failed staged publication is cleaned up without removing the previous preview');
  assert.equal(h.privateBucket.objects.get(`${projectPrefix(EDITOR)}preview/index.html`)!.data.toString(), 'last working preview');
  assert.equal(h.project.internalPreviewStorageUserId, EDITOR, 'previously selected preview remains selected');
  assert.ok(errors.some(message => message.includes('lost its project storage owner')));
});

test('background publication updates artifact manifests without rewriting the live project', async t => {
  const revision = 'a'.repeat(64);
  const h = setup(t, { activeRunnerId: 'runner-1', runnerLeaseVersion: 7 });
  const archive = await previewArchive(t);
  h.mock(deps.RemoteExecutionService, 'readFile', async () => 'stale public manifest');
  h.mock(deps.RemoteExecutionService, 'writeFile', async () => { throw Error('Background work must not overwrite live source'); });
  h.mock(deps.RemoteExecutionService, 'sourceState', async () => ({ revision, buildInputs: 'inputs' }));
  h.mock(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/_agent/build/publish')) return Response.json({ success: true, revision });
    return new Response(new Uint8Array(archive));
  });
  assert.equal(await deps.InternalPublishService.publishInternal(PROJECT, OWNER, undefined, { background: true, expectedRevision: revision }), true);
  assert.equal(h.project.internalPreviewRevision, revision);
  assert.equal(JSON.parse(h.privateBucket.objects.get(`${h.project.internalPreviewPath}bump-backend.json`)!.data.toString()), null);
});

for (const kind of ['compiler', 'transport']) {
  test(`background ${kind} failures retain the last artifact and only source failures offer AI repair`, async t => {
    const revision = 'b'.repeat(64);
    const h = setup(t, { internalPreviewStorageUserId: OWNER });
    const previous = `${projectPrefix(OWNER)}preview/index.html`;
    h.privateBucket.put(previous, 'last complete preview');
    h.mock(console, 'error', () => {});
    h.mock(deps.RemoteExecutionService, 'readFile', async () => 'null\n');
    h.mock(globalThis, 'fetch', async () => kind === 'compiler'
      ? Response.json({ success: false, output: 'src/App.tsx: TS2322: invalid type' })
      : Response.json({ error: 'Gateway unavailable' }, { status: 503 }));
    assert.equal(await deps.InternalPublishService.publishInternal(PROJECT, OWNER, undefined, { background: true, expectedRevision: revision }), false);
    assert.equal(h.privateBucket.objects.get(previous)!.data.toString(), 'last complete preview');
    assert.equal(h.project.internalPreviewPath, undefined);
    if (kind === 'compiler') {
      assert.equal(h.project.draftBuildErrorRevision, revision);
      assert.match(h.project.draftBuildError, /TS2322/);
    } else assert.equal(h.project.draftBuildError, undefined, 'transport errors must not ask the agent to modify source');
  });
}
