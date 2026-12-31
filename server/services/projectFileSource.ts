import type { SourceBundle } from './sourceBundle.js';

export class ProjectSourceError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export function projectSourcePath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024 || /[\0\r\n]/.test(value)) throw new ProjectSourceError('Invalid file path.', 400);
  const path = value.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split('/').some(part => !part || part === '..' || part === '.')) {
    throw new ProjectSourceError('Invalid file path.', 400);
  }
  return path;
}

/** One-file responses; reading source never allocates or resumes a runner. */
export async function resolveProjectSourceFile(path: string, options: {
  liveReady: boolean;
  readLive: () => Promise<string>;
  readSaved: () => Promise<SourceBundle>;
}): Promise<{ content: string; source: 'runner' | 'checkpoint' }> {
  if (options.liveReady) {
    try { return { content: await options.readLive(), source: 'runner' }; }
    catch (error) {
      // A ready filesystem authoritatively reports a deleted/missing file.
      // Do not resurrect it from an older checkpoint.
      if (error instanceof ProjectSourceError) throw error;
      // The lease can drain between readiness inspection and the actual read.
    }
  }
  const saved = await options.readSaved();
  const file = saved.files.find(file => file.path === path);
  if (!file) throw new ProjectSourceError('This file is not available in saved source.', 404);
  return { content: file.content, source: 'checkpoint' };
}
