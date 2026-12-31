import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { localEnvironment, localDirectory } from './local-env.mjs';

// Uses disposable records and prefixes in the existing local stack. No model call.
Object.assign(process.env, localEnvironment());
const { assertLocalConfiguration } = await import('../server/local/config.ts');
assertLocalConfiguration();
assert.equal(process.env.GCP_BUCKET_NAME, 'bump-local-projects');
const { default: mongoose } = await import('mongoose');
const { default: ProjectMetadata } = await import('../server/models/ProjectMetadata.mongoose.ts');
const { TokenUsage } = await import('../server/models/TokenUsage.mongoose.ts');
const { storage, getBucketName, getCheckpointPrefix } = await import('../server/services/checkpoints/config.ts');
const { getVerifiedRestoreArtifact, createRestoreDownloadUrl } = await import('../server/services/checkpoints/restoreArtifact.ts');
const { createInitialTemplateCheckpoint } = await import('../server/services/checkpoints/create.ts');
const { listCheckpoints } = await import('../server/services/checkpoints/manage.ts');
const { projectStoragePrefix, resolveInternalPreviewPrefix } = await import('../server/services/projectStorage.ts');
const { PublishService } = await import('../server/services/PublishService.ts');
const { readLocalTemplate } = await import('./local-template.mjs');

const id = new mongoose.Types.ObjectId();
const aiId = new mongoose.Types.ObjectId();
const aiProjectId = aiId.toString();
const owner = 'local|owner';
const editor = 'local|editor';
const formerEditor = `local|former-editor-${id}`;
const checkpointId = `checkpoint-${Date.now() - 10000}`;
const bucket = storage.bucket(getBucketName());
const publishedBucket = storage.bucket(process.env.GCP_PUBLISHED_BUCKET_NAME);
const slug = `storage-check-${id}`;
let result;

try {
  await mongoose.connect(process.env.MONGODB_URI);
  await ProjectMetadata.create({
    _id: id, aiProjectId: aiId, userId: owner, creatorId: owner,
    workspaceId: new mongoose.Types.ObjectId('000000000000000000000101'),
    name: 'Disposable storage compatibility check', projectPath: `/storage-check/${id}`,
    hasSuccessfulBuild: true, sharedWith: [], publishVisibility: 'public',
    checkpoints: [{ id: checkpointId, timestamp: new Date(Date.now() - 10000) }],
    lastCheckpointId: checkpointId,
  });
  // The former collaborator is no longer a workspace/project member. Only
  // project-scoped historical usage connects their legacy storage to this app.
  await TokenUsage.create({ userId: formerEditor, projectId: id, sessionId: id.toString(), modelName: 'gemini-3.1-pro-preview' });
  const { payload } = await readLocalTemplate();
  const legacyPrefix = `${getCheckpointPrefix(formerEditor, aiProjectId)}${checkpointId}/`;
  const legacyFile = bucket.file(`${legacyPrefix}project.tar.gz`);
  await legacyFile.save(payload, { resumable: false });
  const [metadata] = await legacyFile.getMetadata();
  const checksum = metadata.crc32c ? `crc32c=${metadata.crc32c}` : `md5=${metadata.md5Hash}`;
  const manifestFile = bucket.file(`${legacyPrefix}manifest.json`);
  await manifestFile.save(JSON.stringify({
    schemaVersion: 1, projectId: aiProjectId, checkpointId,
    artifact: { bucket: bucket.name, object: legacyFile.name, generation: String(metadata.generation), sizeBytes: Number(metadata.size), checksum },
  }), { resumable: false, contentType: 'application/json' });
  const [manifestMetadata] = await manifestFile.getMetadata();
  const history = [{ role: 'user', content: 'Former collaborator checkpoint' }];
  await bucket.file(`${legacyPrefix}chat_history.json`).save(JSON.stringify(history), { resumable: false });
  await ProjectMetadata.updateOne({ _id: id }, { $set: {
    checkpointGeneration: String(metadata.generation), checkpointChecksum: checksum,
    checkpointSizeBytes: Number(metadata.size), checkpointManifestGeneration: String(manifestMetadata.generation),
  } });

  assert.deepEqual((await listCheckpoints(owner, aiProjectId)).map(item => item.id), [checkpointId]);
  assert.deepEqual((await listCheckpoints(editor, aiProjectId)).map(item => item.id), [checkpointId]);
  const artifact = await getVerifiedRestoreArtifact(owner, aiProjectId, checkpointId);
  assert.equal(artifact.storageUserId, owner);
  assert.equal(artifact.checksum, checksum);
  assert.deepEqual((await artifact.file.download())[0], payload);
  assert.equal((await legacyFile.exists())[0], true, 'Keep the original collaborator artifact');
  const canonicalPrefix = `${getCheckpointPrefix(owner, aiProjectId)}${checkpointId}/`;
  assert.deepEqual(JSON.parse((await bucket.file(`${canonicalPrefix}chat_history.json`).download())[0].toString()), history);
  const saved = await ProjectMetadata.findById(id).lean();
  assert.equal(saved.checkpointGeneration, artifact.generation);
  assert.equal(saved.checkpoints[0].legacyStorageUserId, formerEditor);
  const again = await getVerifiedRestoreArtifact(editor, aiProjectId, checkpointId);
  assert.equal(again.generation, artifact.generation, 'Resolving a migrated artifact is idempotent');

  // Exercise the actual signed artifact HTTP route used by local runner restore.
  const signedUrl = new URL(await createRestoreDownloadUrl(artifact));
  const response = await fetch(`${process.env.BUMP_LOCAL_API_ORIGIN}${signedUrl.pathname}${signedUrl.search}`);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), payload);

  const ownerPreview = `${projectStoragePrefix(owner, aiProjectId)}preview/`;
  const editorPreview = `${projectStoragePrefix(formerEditor, aiProjectId)}preview/`;
  // The SDK uses resumable uploads for ordinary preview assets. A mapped
  // emulator port must appear in its Location header or the upload fails.
  const resumableProbe = bucket.file(`${ownerPreview}resumable-probe.txt`);
  await resumableProbe.save('resumable upload works');
  assert.equal((await resumableProbe.download())[0].toString(), 'resumable upload works');
  await bucket.file(`${ownerPreview}index.html`).save('<h1>Older owner preview</h1>', { resumable: false });
  await new Promise(resolve => setTimeout(resolve, 25));
  const newestHtml = '<h1>Latest collaborator preview</h1>';
  await bucket.file(`${editorPreview}index.html`).save(newestHtml, { resumable: false });
  await bucket.file(`${editorPreview}app.js`).save('window.storageCheck = "latest";', { resumable: false });
  assert.equal(await resolveInternalPreviewPrefix(aiProjectId, bucket), editorPreview);
  const publishedUrl = await PublishService.publishProject(aiProjectId, owner, slug);
  assert.equal((await publishedBucket.file(`project-${slug}/index.html`).download())[0].toString(), newestHtml);
  assert.equal((await publishedBucket.file(`project-${slug}/app.js`).download())[0].toString(), 'window.storageCheck = "latest";');

  // The real initial-checkpoint writer must use owner storage even when called
  // for an editor. Ordinary generation uses the same ownership policy.
  const created = await createInitialTemplateCheckpoint(editor, aiProjectId, new mongoose.Types.ObjectId().toString());
  assert.ok(created.objectPath.startsWith(getCheckpointPrefix(owner, aiProjectId)));
  assert.equal((await bucket.file(`${getCheckpointPrefix(editor, aiProjectId)}${created.checkpointId}/project.tar.gz`).exists())[0], false);
  result = { status: 'passed', removedCollaboratorRecovery: true, originalPreserved: true, historyPreserved: true,
    ownerAndEditorListings: true, idempotentMigration: true, signedRestoreDownload: true,
    resumableUpload: true, newestPreviewPublished: true, newEditorCheckpointUsesOwnerStorage: true, disposablePublishedUrl: publishedUrl };
} finally {
  const cleanup = await Promise.allSettled([
    ...[owner, editor, formerEditor].flatMap(actor => [
      bucket.deleteFiles({ prefix: getCheckpointPrefix(actor, aiProjectId) }),
      bucket.deleteFiles({ prefix: projectStoragePrefix(actor, aiProjectId) }),
    ]),
    publishedBucket.deleteFiles({ prefix: `project-${slug}/` }),
    TokenUsage.deleteMany({ projectId: id }), ProjectMetadata.deleteOne({ _id: id }),
  ]);
  await mongoose.disconnect();
  const failed = cleanup.filter(item => item.status === 'rejected');
  if (failed.length) throw new AggregateError(failed.map(item => item.reason), 'Disposable storage check cleanup failed');
}
await fs.writeFile(path.join(localDirectory, 'storage-compatibility-result.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
// Imported application services own Redis timers. This one-shot check has
// completed and cleaned up all its records and objects.
process.exit(0);
