import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('internal preview publishing reports a durable success result', async () => {
  const source = await readFile(
    new URL('../services/InternalPublishService.ts', import.meta.url),
    'utf8',
  );

  assert.match(source, /publishInternal\([\s\S]*?\): Promise<boolean>/);
  assert.match(source, /return publishSucceeded/);
  assert.doesNotMatch(source, /Internal build failed[\s\S]{0,160}return;/);
});

test('generation cleanup saves source on stop/failure and leaves static builds outside the chat lock', async () => {
  const source = await readFile(new URL('../ai-engine/Orchestrator.ts', import.meta.url), 'utf8');

  const cleanup = source.slice(source.indexOf('async function executeCleanup'));
  assert.match(cleanup, /persistProjectDraft\(aiProjectId, sessionId, title\)/);
  assert.doesNotMatch(cleanup, /skipCheckpoint|publishInternal|checkAndCommitChanges|startServer/);
  assert.match(source, /clearGlobalAiActiveState[\s\S]*generation_settled[\s\S]*trackGeneration\(refreshProjectDraft/);
});
