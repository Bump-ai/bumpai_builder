/** Save recovery source independently of whether it compiles. Never advance a
 * revision marker until its upload succeeded and the runner is still current. */
export async function saveDraftRevision(options: {
  savedRevision?: string;
  readRevision: () => Promise<string>;
  checkpoint: () => Promise<void>;
  markSaved: (revision: string) => Promise<void>;
}): Promise<{ revision: string; stable: boolean; saved: boolean }> {
  const revision = await options.readRevision();
  if (revision === options.savedRevision) return { revision, stable: true, saved: false };
  await options.checkpoint();
  const stable = await options.readRevision() === revision;
  if (stable) await options.markSaved(revision);
  return { revision, stable, saved: true };
}
