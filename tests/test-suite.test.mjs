import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { discoverTests, selectTests } from '../scripts/test-suite.mjs';

test('new regressions are discovered without allowing service or paid diagnostics into the default suite', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bump-test-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const eligible = [
    'server/tests/future-run-history.test.ts', 'server/agent/future-hmr.test.cjs',
    'tests/future-dom.integration.mjs', 'tests/future-client.test.ts',
    'scripts/tests/future-release.test.cjs',
  ];
  const excluded = [
    'server/tests/local-runtime.integration.test.ts', 'server/diagnostics/paid-tools.ts',
    'scripts/test-local-database.mjs', 'tests/fixtures/nested.test.ts',
  ];
  for (const file of [...eligible, ...excluded]) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), 'throw new Error("discovery must not execute files");');
  }
  assert.deepEqual(discoverTests(root), eligible.sort());
  assert.deepEqual(selectTests(discoverTests(root)), eligible.sort());
  await writeFile(path.join(root, 'server/agent/runtime-images.test.cjs'), 'throw new Error("requires installed Chromium");');
  assert.deepEqual(selectTests(discoverTests(root)), eligible.sort());
  assert.deepEqual(selectTests(discoverTests(root), 'browser'), ['server/agent/runtime-images.test.cjs']);
});

test('focused groups cover the same regressions exactly once as the complete suite', () => {
  const files = discoverTests();
  const groups = ['auth', 'app-auth', 'runner', 'source-bundle', 'support', 'builder', 'billing', 'database', 'app-functions', 'local-unit', 'release', 'browser'];
  const grouped = groups.flatMap(group => selectTests(files, group));
  assert.equal(grouped.length, new Set(grouped).size);
  assert.deepEqual(grouped.sort(), files);
  assert.ok(selectTests(files, 'runner').includes('server/agent/preview-updates.test.cjs'));
  for (const file of ['builder-run-title', 'message-replay', 'run-feedback', 'run-history-cache', 'run-timeline']) {
    assert.ok(selectTests(files, 'builder').includes(`server/tests/${file}.test.ts`));
  }
  assert.ok(selectTests(files, 'auth').includes('server/tests/endpoint-security.test.ts'));
});
