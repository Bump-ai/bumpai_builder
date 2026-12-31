import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create } from 'tar';
import { readRunImage } from '../services/runImage.js';

test('a saved run image only serves bounded raster bytes for the requested file', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'bump-run-image-'));
  try {
    await mkdir(join(cwd, 'public'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAYhnb2UAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(cwd, 'public/cover.png'), png);
    await writeFile(join(cwd, 'public/invalid.png'), '<script>alert(1)</script>');
    await writeFile(join(cwd, 'public/oversized.png'), Buffer.concat([png, Buffer.alloc(512 * 1024)]));
    const file = join(cwd, 'checkpoint.tar.gz');
    await create({ cwd, gzip: true, file }, ['public']);
    const archive = () => createReadStream(file);
    assert.equal(await readRunImage(archive(), 'public/cover.png'), `data:image/png;base64,${png.toString('base64')}`);
    assert.equal(await readRunImage(archive(), 'public/invalid.png'), null);
    assert.equal(await readRunImage(archive(), 'public/oversized.png'), null);
    assert.equal(await readRunImage(archive(), 'public/missing.png'), null);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
