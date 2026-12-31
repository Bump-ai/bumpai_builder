import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createStorage, objectReadUrl, verifyLocalArtifactToken } from '../local/storage.js';
import { assertLocalConfiguration } from '../local/config.js';
import { cacheSourceBundle, readCachedSourceBundle, type SourceBundle } from '../services/sourceBundle.js';
import express from 'express';
import { localRoutes } from '../local/routes.js';
import type { AddressInfo } from 'node:net';

test('local object storage preserves checkpoint and source-cache contracts', async () => {
  assertLocalConfiguration();
  assert.equal(process.env.BUMP_LOCAL_MODE, 'true', 'This integration test requires the isolated local profile');
  const bucket = createStorage().bucket(process.env.GCP_BUCKET_NAME!);
  const prefix = `integration-contract/${randomUUID()}/`;
  const source = bucket.file(`${prefix}project.tar.gz`);
  const copy = bucket.file(`${prefix}checkpoint/project.tar.gz`);
  try {
    await source.save(Buffer.from('checkpoint bytes'), { resumable: false, contentType: 'application/gzip', preconditionOpts: { ifGenerationMatch: 0 } });
    const [metadata] = await source.getMetadata();
    assert.match(String(metadata.generation), /^\d+$/);
    assert.equal(Number(metadata.size), 16);
    assert.ok(metadata.crc32c || metadata.md5Hash);
    await assert.rejects(source.save('overwrite', { resumable: false, preconditionOpts: { ifGenerationMatch: 0 } }), (error: any) => error.code === 412);
    await source.copy(copy);
    assert.equal((await copy.download())[0].toString(), 'checkpoint bytes');
    const [, , listing] = await bucket.getFiles({ prefix, delimiter: '/' });
    assert.ok((listing as any).prefixes.includes(`${prefix}checkpoint/`));

    const url = new URL(await objectReadUrl(copy));
    assert.equal(url.origin, process.env.BUMP_LOCAL_ARTIFACT_ORIGIN);
    const token = url.pathname.split('/').pop()!;
    assert.equal(verifyLocalArtifactToken(token)?.object, copy.name);
    assert.equal(verifyLocalArtifactToken(`${token}tampered`), null);
    const expired = new URL(await objectReadUrl(copy, Date.now() - 1)).pathname.split('/').pop()!;
    assert.equal(verifyLocalArtifactToken(expired), null);

    const bundle: SourceBundle = { schemaVersion: 1, projectId: 'local-project', checkpointId: 'checkpoint-1', generation: String(metadata.generation), files: [], omittedFileCount: 0, omitted: [], truncated: false };
    const cachePath = `${prefix}source-view.json.gz`;
    await cacheSourceBundle(cachePath, bundle);
    assert.deepEqual(await readCachedSourceBundle(cachePath, bundle.generation), bundle);
    assert.equal(await readCachedSourceBundle(cachePath, 'different-generation'), null);
    await cacheSourceBundle(cachePath, bundle);
  } finally {
    await bucket.deleteFiles({ prefix });
  }
});

test('local artifact endpoint enforces signed access and immutable generations', async () => {
  assertLocalConfiguration();
  const app = express();
  app.use('/api/local', localRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const bucket = createStorage().bucket(process.env.GCP_BUCKET_NAME!);
  const file = bucket.file(`integration-contract/${randomUUID()}/artifact.txt`);
  try {
    await file.save('restore this checkpoint', { resumable: false, contentType: 'text/plain' });
    const path = new URL(await objectReadUrl(file)).pathname;
    const response = await fetch(`${origin}${path}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'restore this checkpoint');
    assert.ok(response.headers.get('x-goog-hash'));
    assert.match(response.headers.get('x-goog-generation') || '', /^\d+$/);
    assert.equal((await fetch(`${origin}${path}tampered`)).status, 403);
    const expiredPath = new URL(await objectReadUrl(file, Date.now() - 1)).pathname;
    assert.equal((await fetch(`${origin}${expiredPath}`)).status, 403);
    await file.save('a different generation', { resumable: false });
    assert.equal((await fetch(`${origin}${path}`)).status, 409);
  } finally {
    await file.delete();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
