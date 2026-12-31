import test from 'node:test';
import assert from 'node:assert/strict';
import { saveDraftRevision } from '../services/draftSync.js';

test('interrupted or broken source is checkpointed without a build and unchanged source is skipped', async () => {
  let uploaded = 0, marker: string | undefined;
  const options = { savedRevision: undefined as string | undefined, readRevision: async () => 'broken-but-saved',
    checkpoint: async () => { uploaded++; }, markSaved: async (revision: string) => { marker = revision; } };
  assert.deepEqual(await saveDraftRevision(options), { revision: 'broken-but-saved', stable: true, saved: true });
  assert.equal(marker, 'broken-but-saved');
  assert.equal(uploaded, 1);
  options.savedRevision = marker;
  assert.equal((await saveDraftRevision(options)).saved, false);
  assert.equal(uploaded, 1);
});

test('a failed upload never consumes dirty state, so a later save retries it', async () => {
  let marker: string | undefined, attempts = 0;
  const options = { readRevision: async () => 'draft-2', checkpoint: async () => { if (++attempts === 1) throw Error('storage down'); },
    markSaved: async (revision: string) => { marker = revision; } };
  await assert.rejects(saveDraftRevision(options), /storage down/);
  assert.equal(marker, undefined);
  await saveDraftRevision(options);
  assert.equal(attempts, 2);
  assert.equal(marker, 'draft-2');
});

test('changes arriving during upload are left dirty for the next checkpoint', async () => {
  let revision = 'before', marked = false;
  const result = await saveDraftRevision({ readRevision: async () => revision, checkpoint: async () => { revision = 'after'; }, markSaved: async () => { marked = true; } });
  assert.equal(result.stable, false);
  assert.equal(marked, false);
});
