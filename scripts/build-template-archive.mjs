import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as tar from 'tar';
import { listTemplateFiles } from './template-files.mjs';

const [sourceArgument, outputArgument] = process.argv.slice(2);
if (!sourceArgument || !outputArgument) {
  throw new Error('Usage: node build-template-archive.mjs <source-directory> <output.tar.gz>');
}

const source = path.resolve(sourceArgument);
const output = path.resolve(outputArgument);

if (!(await fs.stat(source)).isDirectory()) throw new Error('Template source must be a directory');
await fs.access(path.join(source, 'package.json'));
await fs.access(path.join(source, 'package-lock.json'));
if (output === source || output.startsWith(`${source}${path.sep}`)) {
  throw new Error('Archive output must be outside the template source');
}

const files = await listTemplateFiles(source);
if (!files.length) throw new Error('Template source is empty');
await fs.mkdir(path.dirname(output), { recursive: true });
await tar.c({
  cwd: source,
  file: output,
  gzip: { level: 9 },
  portable: true,
  noMtime: true,
  follow: false,
  strict: true
}, files);

const archive = await fs.readFile(output);
const digest = `sha256:${createHash('sha256').update(archive).digest('hex')}`;
process.stdout.write(JSON.stringify({ output, digest, sizeBytes: archive.length, fileCount: files.length }));
