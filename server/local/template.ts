import { readFileSync } from 'node:fs';
import { isLocalMode } from './config.js';

/** Read lazily: production images do not need the local development archive. */
export function localTemplateObjectPath(): string {
  if (!isLocalMode()) throw new Error('The local template is available only in explicit local mode');
  const manifest = JSON.parse(readFileSync(new URL('../../scripts/config/template-lock.json', import.meta.url), 'utf8'));
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(manifest.templateVersion) || !/^sha256:[a-f0-9]{64}$/.test(manifest.templateDigest)) {
    throw new Error('Canonical local template provenance is invalid');
  }
  const expected = `templates/react-vite/${manifest.templateVersion}/${manifest.templateDigest.slice(7)}/project.tar.gz`;
  if (manifest.objectPath !== expected) throw new Error('Canonical local template object path is invalid');
  return expected;
}
