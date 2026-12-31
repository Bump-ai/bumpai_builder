import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as tar from 'tar';
const run = promisify(execFile);

test('release archives exclude real environment files and keep only the example configuration', async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'bump-template-archive-'));
  try {
    const source = path.join(scratch, 'source');
    await mkdir(source);
    for (const name of ['package.json', 'package-lock.json', '.env', '.env.local', '.env.production', '.env.example', '.npmrc']) {
      await writeFile(path.join(source, name), name.endsWith('.json') ? '{}' : 'TEST_ONLY=value');
    }
    for (const name of ['.local', '.bumpai', '.cache', 'coverage', 'build', 'dist']) {
      await mkdir(path.join(source, name));
      await writeFile(path.join(source, name, 'runtime-only.txt'), 'not part of a starter');
    }
    const archive = path.join(scratch, 'release.tar.gz');
    await run(process.execPath, ['scripts/build-template-archive.mjs', source, archive]);
    const entries = [];
    await tar.t({ file: archive, onReadEntry: entry => entries.push(entry.path) });
    assert.deepEqual(entries.sort(), ['.env.example', 'package-lock.json', 'package.json']);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
