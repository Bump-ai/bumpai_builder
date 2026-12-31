interface ManifestRunner {
  readFile(projectId: string, path: string): Promise<string>;
  writeFile(projectId: string, path: string, content: string): Promise<unknown>;
}

/** Vite full-reloads for writes to public/. Verification and publication both
 * prepare these manifests, so do not touch an already current public copy. */
export async function writePreviewManifest(runner: ManifestRunner, projectId: string, filename: string, content: string): Promise<void> {
  let existing: string | undefined;
  try { existing = await runner.readFile(projectId, filename); }
  catch { /* Missing/unreadable files still go through the normal guarded write. */ }
  if (existing !== content) await runner.writeFile(projectId, filename, content);
}
