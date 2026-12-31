import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';

const schema = new Schema({ _id: String, owner: String, expiresAt: { type: Date, expires: 0 } }, { versionKey: false });
const Lease = mongoose.models.GitHubSyncLease || mongoose.model('GitHubSyncLease', schema);
const current = new AsyncLocalStorage<{ assert: () => Promise<void> }>();

/** Fail closed: never run concurrent source sync when the coordination store is unavailable. */
export async function withGitHubSyncLease<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  const owner = randomUUID();
  // Finish before the Builder's fifteen-minute source lock expires. Every GitHub
  // request and source promotion rechecks this deadline, not just a timer.
  const deadline = Date.now() + 8 * 60_000;
  try {
    await Lease.findOneAndUpdate({ _id: projectId, expiresAt: { $lte: new Date() } },
      { $set: { owner, expiresAt: new Date(deadline + 60_000) } }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new Error('GitHub is already syncing this project. Try again shortly.');
    throw error;
  }
  const assert = async () => {
    if (Date.now() >= deadline || !await Lease.exists({ _id: projectId, owner, expiresAt: { $gt: new Date() } })) {
      throw new Error('The GitHub sync window ended. Saved work is retained; sync will retry.');
    }
  };
  try { return await current.run({ assert }, work); }
  finally { await Lease.deleteOne({ _id: projectId, owner }); }
}

export async function assertGitHubSyncLease() {
  await current.getStore()?.assert();
}
