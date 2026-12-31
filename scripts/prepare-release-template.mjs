import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLocalTemplate, templateSourceDirectory, templateRepositoryDirectory } from './local-template.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function prepareReleaseTemplate(output, expectedDigest, sourceDirectory) {
  if (!/^sha256:[a-f0-9]{64}$/.test(expectedDigest || '')) throw new Error('An immutable template digest is required');
  const destination = path.resolve(output);
  const templateRoot = await templateRepositoryDirectory();
  const source = path.resolve(sourceDirectory || await templateSourceDirectory());
  if (destination === source || destination.startsWith(`${source}${path.sep}`) ||
      destination === templateRoot || destination.startsWith(`${templateRoot}${path.sep}`)) {
    throw new Error('Release template output must be outside the source and canonical template directory');
  }
  const { manifest, payload } = await readLocalTemplate({ sourceDirectory: source });
  if (manifest.templateDigest !== expectedDigest) throw new Error('Canonical template does not match the environment release pin');
  await fs.mkdir(path.dirname(destination), { recursive: true });
  // Preserve verified compressed bytes. Recompressing an identical tar with a
  // different host zlib can change the release digest.
  await fs.writeFile(destination, payload);
  return {
    output: destination, digest: manifest.templateDigest, templateVersion: manifest.templateVersion,
    sizeBytes: payload.length, fileCount: manifest.fileCount,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output, digest, source] = process.argv.slice(2);
  try {
    if (!output || !digest) throw new Error('Usage: node prepare-release-template.mjs <output.tar.gz> <expected-digest> [source-directory]');
    console.log(JSON.stringify(await prepareReleaseTemplate(output, digest, source)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Release template preparation failed');
    process.exitCode = 1;
  }
}
