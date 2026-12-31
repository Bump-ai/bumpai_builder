import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { assertCheckpointId } from '../services/checkpoints/restoreArtifact.js';

const root = process.cwd();

test('checkpoint IDs are constrained before they are used in GCS paths', () => {
  assert.doesNotThrow(() => assertCheckpointId('checkpoint-1787512972000'));
  assert.throws(() => assertCheckpointId('../project.tar.gz'), /invalid/);
  assert.throws(() => assertCheckpointId('checkpoint-latest'), /invalid/);
});

test('checkpoint restore allocates lazy Runner V2 capacity instead of requiring a healthy pod', async () => {
  const controller = await readFile(path.join(root, 'server/controllers/checkpointController.ts'), 'utf8');
  assert.match(controller, /requestRunnerForBuilder/);
  assert.match(controller, /withRunnerWorkLease/);
  assert.match(controller, /checkpointRestoreOperationId/);
  assert.match(controller, /waitForRunnerRestore/);
  assert.doesNotMatch(controller, /checkPodHealth/);
});

test('checkpoint restore UI waits for its exact durable operation result', async () => {
  const api = await readFile(path.join(root, 'src/lib/api/builder.ts'), 'utf8');
  assert.match(api, /started\?\.operationId/);
  assert.match(api, /checkpointRestoreOperationId !== operationId/);
  assert.match(api, /checkpointRestoreStatus === "succeeded"/);
  assert.match(api, /checkpointRestoreStatus === "failed"/);
  assert.doesNotMatch(api, /if \(project\.status === "active"\) return/);
});

test('Runner V2 restores the user-selected checkpoint and verifies Vite readiness', async () => {
  const runnerRestore = await readFile(path.join(root, 'server/services/runners/RunnerRestoreService.ts'), 'utf8');
  assert.match(runnerRestore, /project\.checkpointRestoreCheckpointId/);
  assert.match(runnerRestore, /getVerifiedRestoreArtifact/);
  assert.match(runnerRestore, /await this\.waitForVite/);
  assert.match(runnerRestore, /checkpointRestoreStatus = 'succeeded'/);
});
