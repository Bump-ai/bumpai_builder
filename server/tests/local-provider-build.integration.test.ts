import test from 'node:test';
import { templateSourceDirectory } from '../../scripts/local-template.mjs';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generateLocalApp, generateLocalFavicon, LOCAL_FIXTURE_ROUTES } from '../local/provider.js';
import { findPreviewRouteContractIssues } from '../validation/routeConsistency.js';

test('fixture-generated source compiles and builds against the actual runner template', { timeout: 45000 }, async () => {
  const template = await templateSourceDirectory();
  await fs.access(path.join(template, 'node_modules/typescript/bin/tsc')).catch(() => {
    throw new Error('Install the local template dependencies with npm run local:setup before this integration test');
  });
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'bump-local-build-'));
  try {
    await fs.cp(template, directory, { recursive: true, filter: (source) => !source.split(path.sep).some((part) => part === 'node_modules' || part === 'dist') });
    if (process.platform === 'win32') {
      await fs.cp(path.join(template, 'node_modules'), path.join(directory, 'node_modules'), { recursive: true });
    } else {
      await fs.symlink(path.join(template, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
    }
    const initial = generateLocalApp('Create an app called "Local Test"', '');
    const followup = generateLocalApp('Change the heading to "Updated Test" and use purple', initial);
    assert.match(followup, /const localRevision = 2/);
    await fs.writeFile(path.join(directory, 'src/App.tsx'), followup);
    await fs.writeFile(path.join(directory, 'src/app-routes.ts'), LOCAL_FIXTURE_ROUTES);
    const favicon = generateLocalFavicon('Change the heading to "Updated Test" and use purple', initial);
    await fs.mkdir(path.join(directory, 'public'), { recursive: true });
    await fs.writeFile(path.join(directory, 'public/favicon.svg'), favicon);
    const sourceFiles = await Promise.all(['src/App.tsx', 'src/app-routes.ts', 'src/components/BuilderPreviewBridge.tsx'].map(async (file) => ({ path: file, content: await fs.readFile(path.join(directory, file), 'utf8') })));
    assert.deepEqual(findPreviewRouteContractIssues(sourceFiles), []);
    try {
      const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      await promisify(execFile)(process.platform === 'win32' ? process.execPath : 'npm',
        process.platform === 'win32' ? [npmCli, 'run', 'build'] : ['run', 'build'],
        { cwd: directory, timeout: 30000, maxBuffer: 1024 * 1024 });
    } catch (error: any) {
      throw new Error(`Generated source did not build against the local template:\n${error.stdout || ''}\n${error.stderr || ''}`, { cause: error });
    }
    assert.ok((await fs.stat(path.join(directory, 'dist/index.html'))).size > 0);
    assert.equal(await fs.readFile(path.join(directory, 'dist/favicon.svg'), 'utf8'), favicon);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
