import 'dotenv/config';
import './preflight.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStorage } from './storage.js';
import { isLocalMode } from './config.js';
import { readLocalTemplate } from '../../scripts/local-template.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export async function seedLocalStorage() {
  if (!isLocalMode()) throw new Error('Storage seeding is only available in local mode');
  const { manifest, payload } = await readLocalTemplate();
  const storage = createStorage();
  for (const name of [process.env.GCP_BUCKET_NAME || 'bump-local-projects', process.env.GCP_PUBLISHED_BUCKET_NAME || 'bump-local-published']) {
    try { await storage.createBucket(name); } catch (error: any) { if (error.code !== 409) throw error; }
  }
  const templateVersion = manifest.templateVersion as string;
  const templateDigest = manifest.templateDigest as string;
  const templateObjectPath = manifest.objectPath as string;
  const bucket = storage.bucket(process.env.GCP_BUCKET_NAME || 'bump-local-projects');
  const template = bucket.file(templateObjectPath);
  try {
    await template.save(payload, { resumable: false, contentType: 'application/gzip', preconditionOpts: { ifGenerationMatch: 0 }, metadata: { metadata: { 'template-sha256': templateDigest, 'template-version': templateVersion } } });
  } catch (error: any) { if (error.code !== 412) throw error; }
  const [stored] = await template.download();
  if (!stored.equals(payload)) throw new Error('Local storage template does not match the canonical release archive');
  const result = { templateVersion, templateDigest, templateObjectPath };
  await fs.mkdir(path.join(root, '.local/template'), { recursive: true });
  await fs.writeFile(path.join(root, '.local/template/release.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedLocalStorage().then((result) => console.log(JSON.stringify(result))).catch((error) => { console.error(error); process.exitCode = 1; });
}
