import { promises as fs } from 'node:fs';
import path from 'node:path';

const excluded = new Set(['.git', 'node_modules', 'dist', 'dist-ssr', 'build', 'coverage', '.local', '.bumpai', '.cache', '.next', '.DS_Store', '.npmrc']);

export async function listTemplateFiles(directory, prefix = '') {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));
  const files = [];
  for (const entry of entries) {
    if (excluded.has(entry.name) || entry.name.endsWith('.tsbuildinfo') || entry.name === '.env' || (entry.name.startsWith('.env.') && entry.name !== '.env.example')) continue;
    if (entry.isSymbolicLink()) throw new Error(`Template may not contain symbolic links: ${path.join(prefix, entry.name)}`);
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listTemplateFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`Unsupported template file: ${relative}`);
  }
  return files;
}
