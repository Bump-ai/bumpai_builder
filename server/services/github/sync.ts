import { randomUUID } from 'node:crypto';
import Project, { type IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import { GitHubAccount, GitHubRepository } from '../../models/GitHub.mongoose.js';
import { Session } from '../../models.js';
import { activeRequests } from '../../ai-engine/index.js';
import { clearGlobalAiActiveState, sendToSession, setGlobalAiActiveState } from '../SocketManager.js';
import { draftRunnerReady, finishDirectCodeBatch, persistProjectDraft, refreshProjectDraft } from '../ProjectDraftService.js';
import { writeSourceCheckpoint } from '../checkpoints/create.js';
import { getVerifiedRestoreArtifact, promoteRestoreArtifact } from '../checkpoints/restoreArtifact.js';
import { restoreCheckpointOnActiveRunner, restoreLegacyCheckpoint } from '../checkpoints/restore.js';
import { createConnectedRepository, ownedInstallation } from './accounts.js';
import { githubConfiguration, githubInstallationToken, githubRequest, GitHubError } from './client.js';
import { downloadGitHubSnapshot, githubCommit, githubHead, pushCheckpoint, readProjectSnapshot, repoPath, validGitBranch } from './source.js';
import { assertGitHubSyncLease, withGitHubSyncLease } from './lease.js';
import { recordGitHubRevision } from './history.js';

type Repository = NonNullable<Awaited<ReturnType<typeof loadRepository>>>;
const workspace = (project: IProjectMetadata) => String(project.workspaceId);
const id = (project: IProjectMetadata) => String(project._id);
const loadRepository = (projectId: string) => GitHubRepository.findOne({ projectId }).lean();

async function withProjectLock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  return withGitHubSyncLease(projectId, work);
}

async function withSourceLock<T>(project: IProjectMetadata, work: (project: IProjectMetadata, sessionId: string) => Promise<T>): Promise<T> {
  const session = await Session.findOne({ project: project.aiProjectId }).sort({ updatedAt: -1 }).select('_id').lean();
  if (!session) throw new GitHubError('Open the project before syncing source.', 409);
  const sessionId = String(session._id);
  if (activeRequests.has(sessionId)) throw new GitHubError('Wait for the current Builder edit to finish.', 409);
  if (!await setGlobalAiActiveState(sessionId, 'active')) throw new GitHubError('Wait for the current Builder edit to finish.', 409);
  const sourceOwner = new AbortController();
  activeRequests.set(sessionId, sourceOwner);
  try {
    const current = await Project.findOne({ _id: project._id, workspaceId: project.workspaceId, status: 'active' });
    if (!current) throw new GitHubError('The project is not ready to sync.', 409);
    if (['queued', 'allocating', 'restoring', 'draining'].includes(current.runnerStatus ?? '')) throw new GitHubError('Wait for the preview to finish updating.', 409);
    if (draftRunnerReady(current)) await persistProjectDraft(String(current.aiProjectId), sessionId);
    const saved = await Project.findById(current._id);
    if (!saved?.lastCheckpointId || saved.status !== 'active') throw new GitHubError('The project source is not ready to sync.', 409);
    return await work(saved, sessionId);
  } finally {
    if (activeRequests.get(sessionId) === sourceOwner) activeRequests.delete(sessionId);
    await clearGlobalAiActiveState(sessionId);
  }
}

async function applyRemoteSource(project: IProjectMetadata, sessionId: string, token: string, repository: Repository, sha: string) {
  const startedAt = new Date();
  const aiProjectId = String(project.aiProjectId);
  // Outgoing sync and polling don't modify source. Close the batch only when
  // the incoming snapshot is about to replace the workspace.
  await finishDirectCodeBatch(aiProjectId, sessionId);
  const repo = repoPath(repository.owner, repository.name);
  const commit = await githubCommit(token, repo, sha);
  const archive = await downloadGitHubSnapshot(token, repo, sha);
  const checkpoint = await (async () => {
    try { await assertGitHubSyncLease(); return await writeSourceCheckpoint(project.userId, aiProjectId, archive.open()); }
    finally { await archive.dispose(); }
  })();
  const operationId = randomUUID();
  const title = `GitHub · ${commit.message.split(/\r?\n/)[0].trim().slice(0, 120) || sha.slice(0, 7)}`;
  const active = draftRunnerReady(project);
  await assertGitHubSyncLease();
  const fenced = await Project.updateOne({ _id: project._id, status: 'active', lastCheckpointId: project.lastCheckpointId,
    activeRunnerId: project.activeRunnerId ?? null, runnerLeaseVersion: project.runnerLeaseVersion ?? null },
    { $set: { status: 'restoring', checkpointRestoreStatus: 'restoring', checkpointRestoreOperationId: operationId, checkpointRestoreCheckpointId: checkpoint.checkpointId, checkpointRestoreStartedAt: new Date() },
      $push: { checkpoints: { id: checkpoint.checkpointId, timestamp: new Date(), title, storageUserId: project.userId } } });
  if (!fenced.modifiedCount) throw new GitHubError('The project changed during sync. GitHub will retry.', 409);
  const filter = { _id: project._id, checkpointRestoreOperationId: operationId };
  try {
    if (active && process.env.RUNNER_POOL_V2 === 'true' && project.activeRunnerId) {
      await restoreCheckpointOnActiveRunner(project, project.userId, checkpoint.checkpointId, operationId);
    } else if (active) {
      await restoreLegacyCheckpoint(project.userId, aiProjectId, checkpoint.checkpointId);
    } else {
      await promoteRestoreArtifact(project.userId, aiProjectId, await getVerifiedRestoreArtifact(project.userId, aiProjectId, checkpoint.checkpointId));
    }
    await Project.updateOne(filter, {
      $set: { status: 'active', checkpointRestoreStatus: 'succeeded', checkpointRestoreCompletedAt: new Date(), lastCheckpointId: checkpoint.checkpointId, lastCheckpointAt: new Date(),
        checkpointStorageUserId: project.userId, checkpointGeneration: checkpoint.generation, checkpointChecksum: checkpoint.checksum,
        checkpointSizeBytes: checkpoint.sizeBytes, checkpointManifestGeneration: checkpoint.manifestGeneration },
      $unset: { draftCheckpointRevision: 1, draftSyncAt: 1, checkpointRestoreErrorCode: 1 },
    });
    const restoredDraft = active ? await persistProjectDraft(aiProjectId, sessionId).catch(() => undefined) : undefined;
    await recordGitHubRevision({ projectId: aiProjectId, sessionId, beforeCheckpointId: project.lastCheckpointId,
      afterCheckpointId: checkpoint.checkpointId, title, sha, startedAt, sourceRevision: restoredDraft?.revision }).catch(() => {
      console.warn('[GitHub] Source was restored but its history entry could not be recorded.');
    });
    return { checkpointId: restoredDraft?.checkpointId || checkpoint.checkpointId, operationId };
  } catch (error) {
    await Project.updateOne(filter, { $set: { status: 'active', checkpointRestoreStatus: 'failed', checkpointRestoreErrorCode: 'GITHUB_RESTORE_FAILED' } });
    throw error;
  }
}

export async function connectGitHubProject(project: IProjectMetadata, userId: string, accountId: string, installationId: number) {
  return withProjectLock(id(project), async () => {
    if (await loadRepository(id(project))) throw new GitHubError('This project already has a repository connection.', 409);
    const installation = await ownedInstallation(accountId, workspace(project), userId, installationId);
    const owner = installation.account.login;
    const name = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 55) || 'bump-project';
    return withSourceLock(project, async saved => {
      const source = await readProjectSnapshot(saved.userId, String(saved.aiProjectId), saved.lastCheckpointId!);
      const record = await GitHubRepository.create({ projectId: id(project), workspaceId: workspace(project), accountId, installationId, owner, name,
        branch: 'main', status: 'initializing', nextSyncAt: new Date(Date.now() + 600_000) });
      let created = false;
      try {
        const repository = await createConnectedRepository(id(project), workspace(project), userId);
        created = true;
        const repo = repoPath(repository.owner.login, repository.name);
        await GitHubRepository.updateOne({ _id: record._id }, { $set: { repoId: repository.id, owner: repository.owner.login, name: repository.name, branch: repository.default_branch } });
        const installationToken = await githubInstallationToken(installationId, repository.id);
        const initial = await githubHead(installationToken, repo, repository.default_branch);
        await GitHubRepository.updateOne({ _id: record._id }, { $set: { head: initial } });
        const head = await pushCheckpoint(installationToken, repo, repository.default_branch, initial, 'Sync project from Bump AI', source);
        await GitHubRepository.updateOne({ _id: record._id }, { $set: { head, checkpoint: saved.lastCheckpointId, status: 'synced', checkedAt: new Date(), syncedAt: new Date(), nextSyncAt: new Date() } });
      } catch (error) {
        if (created) await GitHubRepository.updateOne({ _id: record._id }, { $set: { status: 'error', nextSyncAt: new Date() } });
        else await GitHubRepository.deleteOne({ _id: record._id });
        throw error;
      }
      return loadRepository(id(project));
    });
  });
}

export async function syncGitHubProject(project: IProjectMetadata, compareOnly = false) {
  return withProjectLock(id(project), async () => {
    const linked = await loadRepository(id(project));
    if (!linked?.repoId || linked.workspaceId !== workspace(project)) throw new GitHubError('Connect a repository first.', 404);
    if (!await GitHubAccount.exists({ _id: linked.accountId, workspaceId: linked.workspaceId, kind: 'git' })) throw new GitHubError('Reconnect this GitHub installation.', 401);
    try {
      const token = await githubInstallationToken(linked.installationId, linked.repoId);
      const repo = repoPath(linked.owner, linked.name);
      const branch = linked.nextBranch || linked.branch;
      const remote = await githubHead(token, repo, branch);
      if (compareOnly) {
        const status = remote === linked.head ? (project.lastCheckpointId === linked.checkpoint ? 'synced' : 'syncing')
          : project.lastCheckpointId === linked.checkpoint ? 'ahead' : 'diverged';
        await GitHubRepository.updateOne({ _id: linked._id }, { $set: { status, checkedAt: new Date() } });
        return loadRepository(id(project));
      }
      if (!linked.nextBranch && linked.head === remote && linked.checkpoint === project.lastCheckpointId && linked.status === 'synced' && !draftRunnerReady(project)) {
        await GitHubRepository.updateOne({ _id: linked._id }, { $set: { checkedAt: new Date() } });
        return linked;
      }
      const restore = await withSourceLock(project, async (saved, sessionId) => {
        let checkpoint = saved.lastCheckpointId!;
        let head = remote;
        let recoveryBranch = linked.recoveryBranch;
        let restoredSource: Awaited<ReturnType<typeof applyRemoteSource>> | undefined;
        const localChanged = checkpoint !== linked.checkpoint;
        if (linked.head && (linked.nextBranch || remote !== linked.head)) {
          if (localChanged && linked.checkpoint) {
            // Preserve the exact local checkpoint on a branch off the last agreed commit.
            const recovery = `bump-sync/${Date.now()}`;
            await githubRequest(token, `${repo}/git/refs`, 'POST', { ref: `refs/heads/${recovery}`, sha: linked.head });
            await pushCheckpoint(token, repo, recovery, linked.head, 'Save Bump AI work before syncing GitHub', await readProjectSnapshot(saved.userId, String(saved.aiProjectId), checkpoint));
            recoveryBranch = recovery;
            await GitHubRepository.updateOne({ _id: linked._id }, { $set: { recoveryBranch } });
          }
          if (remote !== linked.head || localChanged) {
            restoredSource = await applyRemoteSource(saved, sessionId, token, linked, remote);
            checkpoint = restoredSource.checkpointId;
          }
        } else if (localChanged || !linked.head) {
          const title = saved.checkpoints?.find(item => item.id === checkpoint)?.title || 'Update project from Bump AI';
          head = await pushCheckpoint(token, repo, branch, remote, title, await readProjectSnapshot(saved.userId, String(saved.aiProjectId), checkpoint));
        }
        await GitHubRepository.updateOne({ _id: linked._id }, { $set: { branch, head, checkpoint, recoveryBranch, status: 'synced', checkedAt: new Date(),
          ...((head !== linked.head || checkpoint !== linked.checkpoint || branch !== linked.branch) ? { syncedAt: new Date() } : {}) },
          $unset: { nextBranch: 1 } });
        return restoredSource ? { ...restoredSource, sessionId } : undefined;
      });
      // A connected editor can request the restored preview as soon as this arrives.
      // Release the session source lock first so the runner start is accepted.
      if (restore) {
        const { sessionId, ...details } = restore;
        sendToSession(sessionId, { type: 'checkpoint_restored', source: 'github', ...details });
        void refreshProjectDraft(String(project.aiProjectId), { force: true }).catch(() => undefined);
      }
    } catch (error) {
      const status = error instanceof GitHubError && [401, 403, 404].includes(error.status) ? 'reconnect'
        : error instanceof GitHubError && error.status === 409 ? 'syncing'
          : error instanceof GitHubError && error.status === 422 ? 'diverged' : 'error';
      await GitHubRepository.updateOne({ _id: linked._id }, { $set: { status, checkedAt: new Date() } });
      throw error;
    }
    return loadRepository(id(project));
  });
}

export async function githubProjectBranches(project: IProjectMetadata) {
  const link = await loadRepository(id(project));
  if (!link?.repoId || link.workspaceId !== workspace(project)) throw new GitHubError('Connect a repository first.', 404);
  const token = await githubInstallationToken(link.installationId, link.repoId);
  const branches: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const rows = await githubRequest<{ name: string }[]>(token, `${repoPath(link.owner, link.name)}/branches?per_page=100&page=${page}`);
    branches.push(...rows.map(row => row.name));
    if (rows.length < 100) break;
  }
  return branches;
}

export async function setGitHubBranch(project: IProjectMetadata, branch: unknown, create: boolean) {
  if (!validGitBranch(branch)) throw new GitHubError('Enter a valid Git branch name.');
  await withProjectLock(id(project), async () => {
    const link = await loadRepository(id(project));
    if (!link?.repoId || link.workspaceId !== workspace(project)) throw new GitHubError('Connect a repository first.', 404);
    if (link.nextBranch) throw new GitHubError('Wait for the current branch switch.', 409);
    if (!create && branch === link.branch) return;
    const token = await githubInstallationToken(link.installationId, link.repoId);
    const repo = repoPath(link.owner, link.name);
    await withSourceLock(project, async saved => {
      if (create) {
        const sha = await githubHead(token, repo, link.branch);
        if (sha !== link.head) throw new GitHubError('Sync the latest GitHub changes before creating a branch.', 409);
        await githubRequest(token, `${repo}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha });
        const head = await pushCheckpoint(token, repo, branch, sha, 'Create branch with saved Bump AI work',
          await readProjectSnapshot(saved.userId, String(saved.aiProjectId), saved.lastCheckpointId!));
        await GitHubRepository.updateOne({ _id: link._id }, { $set: { branch, head, checkpoint: saved.lastCheckpointId,
          status: 'synced', checkedAt: new Date(), syncedAt: new Date(), nextSyncAt: new Date() } });
        return;
      } else {
        await githubHead(token, repo, branch);
      }
      await GitHubRepository.updateOne({ _id: link._id }, { $set: { nextBranch: branch, status: 'syncing', nextSyncAt: new Date() } });
    });
  });
  return syncGitHubProject(project);
}

export async function disconnectGitHubProject(project: IProjectMetadata) {
  await withProjectLock(id(project), () => GitHubRepository.deleteOne({ projectId: id(project), workspaceId: workspace(project) }));
}

export function startGitHubSyncMaintenance() {
  if (!githubConfiguration('git') || process.env.ROLE === 'prewarm_worker') return () => {};
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const links = await GitHubRepository.find({ repoId: { $exists: true }, nextSyncAt: { $lte: new Date() } }).sort('nextSyncAt').limit(8).lean();
      for (const link of links) {
        const next = await GitHubRepository.updateOne({ _id: link._id, nextSyncAt: { $lte: new Date() } }, { $set: { nextSyncAt: new Date(Date.now() + 60_000) } });
        if (!next.modifiedCount) continue;
        const project = await Project.findOne({ _id: link.projectId, workspaceId: link.workspaceId, status: 'active' });
        if (project) await syncGitHubProject(project).catch(() => undefined);
      }
    } catch { console.warn('[GitHub] Sync maintenance will retry.'); }
    finally { busy = false; }
  }, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}
