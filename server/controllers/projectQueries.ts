import { restrictProjectList } from '../services/connectionSharing.js';
import { touchDatabaseActivity } from '../services/app-database/activity.js';
// File: server/controllers/projectQueries.ts
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import { Session, type ChatMessage } from '../models.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { SOURCE_ARCHIVE_MAX_BYTES } from '../services/sourceBundle.js';
import { loadSavedSourceBundle } from '../services/savedSourceBundle.js';
import { PublishBusyError, PublishService } from '../services/PublishService.js';
import { PublicationLimitError } from '../services/publicationCapacity.js';
import { TaskSystem } from '../tools/task-system/TaskSystem.js';
import { getVerifiedRestoreArtifact } from '../services/checkpoints/restoreArtifact.js';
import { hasBuiltProjectPreview } from '../services/checkpoints/starter.js';
import { SupabaseError } from '../services/supabase/policy.js';
import { AppDatabaseError } from '../services/app-database/config.js';
import { isLocalMode } from '../local/config.js';
import { localRunnerRuntime } from '../local/runnerRuntime.js';
import { runnerIdentityService } from '../services/runners/RunnerIdentityService.js';
import { ProjectSourceError, projectSourcePath, resolveProjectSourceFile } from '../services/projectFileSource.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';
import { getSavedRunCreditValueUsd } from '../billing/runCreditValue.js';
import {
  getRunTextPatch, pageRunTextPatch, readRunDiffCursor,
  RUN_DIFF_PREFETCH_LINES, RUN_DIFF_DETAILS_LINES,
} from '../services/runTextDiff.js';
import { readRunImage, RUN_IMAGE_PATH } from '../services/runImage.js';
import { securityTimelineLabel } from '../../src/lib/builder/wire-normalizer.js';
import { cleanTimeline, timelineFile, type RunTimelineEntry } from '../../src/lib/builder/run-timeline.js';
import { parseRunFeedback } from '../../src/lib/builder/run-feedback.js';

async function attachProjectCreators(projects: any[]) {
  const creatorIds = Array.from(new Set(
    projects
      .map(project => String(project.creatorId || project.userId || '').trim())
      .filter(Boolean)
  ));

  if (creatorIds.length === 0) return projects;

  const profiles = await Profile.find({ auth0Id: { $in: creatorIds } })
    .select('auth0Id name avatar username')
    .lean();
  const profilesById = new Map(profiles.map(profile => [profile.auth0Id, profile]));

  return projects.map(project => {
    const creatorId = String(project.creatorId || project.userId || '').trim();
    const profile = profilesById.get(creatorId);
    if (!profile) return project;

    return {
      ...project,
      creator: {
        id: creatorId,
        name: profile.name || creatorId,
        avatar: profile.avatar || null,
        username: profile.username || null
      }
    };
  });
}

// ==================================================================================
// GET USER PROJECTS (List with pagination & search)
// ==================================================================================
export async function getUserProjects(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { status = 'active', limit = 20, offset = 0, search = '', workspaceId, folderId, sortBy = 'updatedAt', sortOrder = 'desc', publishVisibility, creatorId, scope, publishStatus, projectIds, recent } = req.query;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const parsedLimit = Number(limit);
    const parsedOffset = Number(offset);
    const safeLimit = Number.isSafeInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 20;
    const safeOffset = Number.isSafeInteger(parsedOffset) ? Math.max(parsedOffset, 0) : 0;

    const requestedStatus = typeof status === 'string' ? status : 'active';
    const safeStatus = ['active', 'archived', 'deleted'].includes(requestedStatus) ? requestedStatus : 'active';
    let statusFilter: any = safeStatus;
    if (safeStatus === 'active') statusFilter = { $in: ['active', 'creating'] };

    const searchFilter = search && typeof search === 'string' && search.trim()
      ? { name: { $regex: search.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }
      : {};

    if (folderId && folderId !== 'null' && (typeof folderId !== 'string' || !mongoose.isValidObjectId(folderId))) {
      return res.status(400).json({ error: 'Invalid folder ID' });
    }
    const folderFilter = folderId && typeof folderId === 'string' && folderId !== 'null'
      ? { folderId: new mongoose.Types.ObjectId(folderId) }
      : {};

    const rootFolderFilter = folderId === 'null'
      ? { folderId: null }
      : {};

    const ids = typeof projectIds === 'string' ? projectIds.split(',') : [];
    if (projectIds !== undefined && (!ids.length || ids.length > 200 || ids.some(id => !mongoose.isValidObjectId(id)))) {
      return res.status(400).json({ error: 'Invalid project filter' });
    }
    const publishedUrl = { $type: 'string', $ne: '' };
    const publicationFilters = [];
    if (publishStatus === 'published' || scope === 'published') publicationFilters.push({ publishedUrl });
    if (publishStatus === 'private') publicationFilters.push({ publishedUrl, publishVisibility: { $in: ['workspace', 'selected'] } });
    if (publishStatus === 'public') publicationFilters.push({ publishedUrl, publishVisibility: { $nin: ['workspace', 'selected'] } });
    if (publishStatus === 'unpublished' || publishVisibility === 'not-published') {
      publicationFilters.push({ $or: [{ publishedUrl: { $not: { $type: 'string' } } }, { publishedUrl: '' }] });
    }
    if (typeof publishVisibility === 'string' && ['public', 'workspace', 'selected', 'selected_members'].includes(publishVisibility)) {
      publicationFilters.push({ publishedUrl, publishVisibility: publishVisibility === 'selected_members' ? 'selected' : publishVisibility });
    }
    const libraryFilters = {
      ...(publicationFilters.length ? { $and: publicationFilters } : {}),
      ...(ids.length ? { _id: { $in: ids.map(id => new mongoose.Types.ObjectId(id)) } } : {}),
      ...(recent === 'true' ? { lastAccessedAt: { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } } : {}),
    };

    const creatorFilter = creatorId && typeof creatorId === 'string' ? { creatorId: creatorId } : {};
    const scopeFilter = scope === 'shared'
      ? { 'sharedWith.userId': userId }
      : {};

    const validSortFields = ['updatedAt', 'createdAt', 'name', 'lastAccessedAt'];
    const safeSortBy = validSortFields.includes(String(sortBy)) ? String(sortBy) : 'updatedAt';
    const safeSortOrder = sortOrder === 'asc' ? 1 : -1;
    const sortObj: Record<string, 1 | -1> = { [safeSortBy]: safeSortOrder as 1 | -1 };

    let targetWorkspaceId: mongoose.Types.ObjectId | undefined;

    if (workspaceId && typeof workspaceId === 'string') {
      if (!mongoose.isValidObjectId(workspaceId)) {
        return res.status(400).json({ error: 'Invalid workspace ID' });
      }
      targetWorkspaceId = new mongoose.Types.ObjectId(workspaceId);

      const WorkspaceMember = (await import('../models/WorkspaceMember.mongoose.js')).default;
      const membership = await WorkspaceMember.exists({ workspaceId: targetWorkspaceId, userId });

      const query: any = {
        status: statusFilter,
        ...(membership && scope !== 'shared'
          ? { workspaceId: targetWorkspaceId, visibility: { $ne: 'invited' } }
          : { workspaceId: targetWorkspaceId, 'sharedWith.userId': userId })
      };
      Object.assign(query, searchFilter, libraryFilters, creatorFilter, scopeFilter);
      Object.assign(query, folderId === 'null' ? rootFolderFilter : folderFilter);

      await restrictProjectList(query, userId);
      const projects = await ProjectMetadata.find(query)
        .sort(sortObj)
        .limit(safeLimit)
        .skip(safeOffset)
        .populate('templateId')
        .lean();
      const total = await ProjectMetadata.countDocuments(query);
      const enrichedProjects = await attachProjectCreators(projects);
      return res.json({
        success: true, data: enrichedProjects,
        pagination: { total, limit: safeLimit, offset: safeOffset, hasMore: (safeOffset + projects.length) < total }
      });
    } else {
      try {
        const WorkspaceMember = (await import('../models/WorkspaceMember.mongoose.js')).default;
        const memberships = await WorkspaceMember.find({ userId });
        const workspaceIds = memberships.map(m => m.workspaceId);

        const query: any = {
          status: statusFilter,
          $or: [
            ...(workspaceIds.length > 0 ? [
              { workspaceId: { $in: workspaceIds }, visibility: { $ne: 'invited' } },
              { workspaceId: { $in: workspaceIds }, userId: userId }
            ] : []),
            { 'sharedWith.userId': userId }
          ]
        };
        Object.assign(query, searchFilter, libraryFilters, creatorFilter, scopeFilter);
        Object.assign(query, folderId === 'null' ? rootFolderFilter : folderFilter);

        if (workspaceIds.length === 0) {
          const sharedCount = await ProjectMetadata.countDocuments({ status: statusFilter, 'sharedWith.userId': userId });
          if (sharedCount === 0) {
            return res.json({
              success: true, data: [],
              pagination: { total: 0, limit: safeLimit, offset: safeOffset, hasMore: false }
            });
          }
        }

        await restrictProjectList(query, userId);
        const projects = await ProjectMetadata.find(query)
          .sort(sortObj)
          .limit(safeLimit)
          .skip(safeOffset)
          .populate('templateId')
          .lean();
        const total = await ProjectMetadata.countDocuments(query);
        const enrichedProjects = await attachProjectCreators(projects);
        return res.json({
          success: true, data: enrichedProjects,
          pagination: { total, limit: safeLimit, offset: safeOffset, hasMore: (safeOffset + projects.length) < total }
        });
      } catch (err) {
        console.error('[ProjectQueries] Failed to fetch authorized workspaces:', err);
        return res.status(503).json({ error: 'Unable to verify workspace access' });
      }
    }
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch projects' });
  }
}

// ==================================================================================
// GET SINGLE PROJECT
// ==================================================================================
export async function getProject(req: Request, res: Response) {
  try {
    // @ts-ignore
    const project = req.project;
    const lastSession = await Session.findOne({ project: project.aiProjectId }).sort({ updatedAt: -1 });
    if (project.status === 'active') {
      project.lastAccessedAt = new Date();
      await project.save();
      if (project.databaseProvider === 'bump') await touchDatabaseActivity(String(project._id));
    }
    res.json({ success: true, project: { ...project.toObject(), hasSuccessfulBuild: hasBuiltProjectPreview(project), sessionId: lastSession ? lastSession._id : null } });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch project' });
  }
}

// ==================================================================================
// UPDATE PROJECT
// ==================================================================================
export async function updateProject(req: Request, res: Response) {
  try {
    const { projectId } = req.params;
    const { name, description, thumbnail, tags, isPublic } = req.body;
    const project = await ProjectMetadata.findByIdAndUpdate(
      projectId,
      { name, description, thumbnail, tags, isPublic, updatedAt: new Date() },
      { new: true }
    );
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json({ success: true, project });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update project' });
  }
}

// ==================================================================================
// ARCHIVE PROJECT
// ==================================================================================
export async function archiveProject(req: Request, res: Response) {
  try {
    const { projectId } = req.params;
    const project = await ProjectMetadata.findByIdAndUpdate(
      projectId, { status: 'archived', updatedAt: new Date() }, { new: true }
    );
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json({ success: true, project });
  } catch (error) {
    res.status(500).json({ error: 'Failed to archive project' });
  }
}

// ==================================================================================
// RESTORE PROJECT (from archived/deleted)
// ==================================================================================
export async function restoreProject(req: Request, res: Response) {
  try {
    const { projectId } = req.params;
    const project = await ProjectMetadata.findByIdAndUpdate(
      projectId, { status: 'active', updatedAt: new Date() }, { new: true }
    );
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json({ success: true, project });
  } catch (error) {
    res.status(500).json({ error: 'Failed to restore project' });
  }
}

// ==================================================================================
// GET PROJECT TASKS
// ==================================================================================
export async function getProjectTasks(req: Request, res: Response) {
  try {
    // @ts-ignore
    const projectMetadata = req.project;
    if (!projectMetadata) return res.status(404).json({ error: 'Project not found' });
    const aiProjectId = projectMetadata.aiProjectId.toString();
    const taskSystem = await TaskSystem.create(aiProjectId);
    const tasks = await taskSystem.getTasks();
    res.json({ success: true, tasks });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch project tasks' });
  }
}

// ==================================================================================
// READ PROJECT FILE (via RemoteExecutionService)
// ==================================================================================
export async function readProjectFile(req: Request, res: Response) {
  try {
    // @ts-ignore
    const projectMetadata = req.project;
    if (!projectMetadata) return res.status(404).json({ error: 'Project not found' });

    const filePath = projectSourcePath(req.body?.path);
    const aiProjectIdStr = projectMetadata.aiProjectId.toString();
    const liveReady = isLocalMode()
      ? localRunnerRuntime.getStatus(aiProjectIdStr) === 'READY'
      : process.env.RUNNER_POOL_V2 === 'true'
        ? Boolean(projectMetadata.activeRunnerId && ['active', 'idle', 'ready'].includes(projectMetadata.runnerStatus))
        : Boolean(projectMetadata.activeVitePodId);
    const file = await resolveProjectSourceFile(filePath, {
      liveReady,
      async readLive() {
        const identity = process.env.RUNNER_POOL_V2 === 'true' && !isLocalMode()
          ? await runnerIdentityService.getForProject(aiProjectIdStr)
          : await RemoteExecutionService.getControlIdentity(aiProjectIdStr);
        if ('state' in identity && identity.state !== 'ACTIVE' && identity.state !== 'IDLE') throw new Error('Runner is draining');
        const response = await fetch(`${identity.baseUrl}/_agent/fs/read`, {
          method: 'POST', headers: { ...identity.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ path: filePath }), signal: AbortSignal.timeout(5000),
        });
        const payload = await response.json() as { content?: string; error?: string };
        if (!response.ok) {
          if (response.status === 404 || /ENOENT|no such file/i.test(payload.error || '')) throw new ProjectSourceError('File not found in the running app.', 404);
          throw new Error('Runner file read unavailable');
        }
        if (typeof payload.content !== 'string') throw new Error('Invalid runner file response');
        return payload.content;
      },
      readSaved: () => loadSavedSourceBundle(projectMetadata),
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, ...file });
  } catch (error: any) {
    if (error instanceof ProjectSourceError) return res.status(error.status).json({ error: error.message });
    console.error('[ProjectQueries] Failed to read current or saved project file.');
    res.status(500).json({ error: 'Failed to read project file' });
  }
}

export async function getBuilderRun(req: Request, res: Response) {
  const project = req.project;
  const requestId = req.params.requestId;
  if (!project || typeof requestId !== 'string' || !/^[\w-]{1,128}$/.test(requestId)) {
    return res.status(404).json({ error: 'Run not found.' });
  }
  const run = await BuilderRunRevision.findOne({ projectId: String(project.aiProjectId), requestId }).select('+feedback').lean();
  if (!run) return res.status(404).json({ error: 'This run has no saved revision history.' });
  res.setHeader('Cache-Control', 'private, no-store');
  const durationMs = Math.max(0, +run.finishedAt - +run.startedAt);
  const actorKey = req.userId && createHash('sha256').update(req.userId).digest('hex');
  const votes = run.feedback as unknown as Record<string, string> | undefined;
  const platformCreditValueUsd = await getSavedRunCreditValueUsd(project._id, run).catch(() => {
    console.warn('[BuilderRun] Platform credit value could not be loaded.');
    return undefined;
  });
  const summary = {
    requestId, durationMs, outcome: run.outcome, creditsUsed: run.creditsUsed,
    platformCreditValueUsd,
    beforeCheckpointId: run.beforeCheckpointId, afterCheckpointId: run.afterCheckpointId,
    previewId: run.previewId,
    ...(run.directCodePaths && run.previewId ? { previewOutdated: !run.sourceRevision || run.previewSourceRevision !== run.sourceRevision } : {}),
    feedback: actorKey ? votes?.[actorKey] : undefined,
  };
  if (req.query.summary === '1') return res.json({ ...summary, timeline: [], changes: [] });
  const path = typeof req.query.path === 'string' ? req.query.path : undefined;
  const session = path === undefined
    ? await Session.findOne({ _id: run.sessionId, project: project.aiProjectId }).select('chatHistory').lean()
    : null;
  const history: ChatMessage[] = session?.chatHistory || [];
  const runHistory = history.filter(message => message.requestId === requestId);
  const hasSecuritySteps = runHistory.some(message => message.stepId?.startsWith('security-tool-'));
  const timeline: RunTimelineEntry[] = run.directCodePaths
    ? run.directCodePaths.slice(0, 160).map((path: string) => ({ id: path, label: `Edited ${path}`, timestamp: run.finishedAt.toISOString(), status: 'completed' as const }))
    : cleanTimeline(runHistory
    .filter(message => message.isToolCall || message.role === 'build' || message.role === 'subtask' || message.stepId?.startsWith('security-tool-'))
    .filter(message => !hasSecuritySteps || !/^Tool executed: (?:get_app_security_findings|manage_app_security_finding)$/.test(message.content))
    .map(message => ({ id: message.isToolCall ? message.stepId : undefined, label: securityTimelineLabel(message.content).slice(0, 400), timestamp: new Date(message.timestamp).toISOString(), status: message.status, detail: message.timelineDetail })))
    .slice(0, 160);
  const response = { ...summary, timeline };
  if (typeof req.query.image === 'string') {
    const path = req.query.image;
    if (path.length > 180 || !RUN_IMAGE_PATH.test(path) ||
        !timeline.some(entry => { const file = timelineFile(entry.label); return file?.verb === 'Read' && file.path === path; })) {
      return res.status(404).json({ error: 'No saved image read for this run.' });
    }
    for (const checkpointId of new Set([run.afterCheckpointId, run.beforeCheckpointId])) {
      if (!checkpointId) continue;
      try {
        const artifact = await getVerifiedRestoreArtifact(project.userId, String(project.aiProjectId), checkpointId);
        if (artifact.sizeBytes > SOURCE_ARCHIVE_MAX_BYTES) continue;
        const src = await readRunImage(artifact.file.createReadStream(), path);
        if (src) return res.json({ src });
      } catch { /* The other saved checkpoint may still have the image. */ }
    }
    return res.status(404).json({ error: 'The image is unavailable in the saved checkpoints.' });
  }
  if (!run.beforeCheckpointId || !run.afterCheckpointId) {
    if (path !== undefined) return res.status(409).json({ error: 'The saved source for this diff is unavailable.' });
    return res.json({ ...response, changes: [], sourceUnavailable: true });
  }
  try {
    const load = (lastCheckpointId: string) => loadSavedSourceBundle({
      userId: project.userId, aiProjectId: project.aiProjectId, lastCheckpointId,
    });
    const [before, after] = await Promise.all([load(run.beforeCheckpointId), load(run.afterCheckpointId)]);
    const previous = new Map(before.files.map(file => [file.path, file.content]));
    const next = new Map(after.files.map(file => [file.path, file.content]));
    const omitted = new Set([...before.omitted, ...after.omitted].map(file => file.path));
    const unknownBefore = before.omittedFileCount > before.omitted.length;
    const unknownAfter = after.omittedFileCount > after.omitted.length;
    const isChanged = (path: string) => !omitted.has(path) && previous.get(path) !== next.get(path) &&
      (!unknownBefore || previous.has(path)) && (!unknownAfter || next.has(path));
    const patchFor = (path: string, options: Parameters<typeof getRunTextPatch>[3]) => getRunTextPatch(
      JSON.stringify([project.aiProjectId, before.checkpointId, before.generation, after.checkpointId, after.generation, path]),
      previous.get(path), next.get(path), options,
    );
    if (path !== undefined) {
      if (!isChanged(path)) return res.status(404).json({ error: 'That file has no saved text change in this run.' });
      const cursor = readRunDiffCursor(req.query.cursor);
      if (req.query.cursor !== undefined && !cursor) return res.status(400).json({ error: 'Invalid diff page.' });
      const patch = patchFor(path, { timeout: 125, mode: cursor?.mode }) ??
        (cursor ? undefined : patchFor(path, { timeout: 0, mode: 'grouped' }));
      if (!patch) return res.status(503).json({ error: 'Could not calculate this diff page. Try again.' });
      const page = pageRunTextPatch(patch, cursor?.offset);
      if (cursor && !page.hunks.length) return res.status(404).json({ error: 'No more diff lines.' });
      return res.json(page);
    }
    const paths = [...new Set([...previous.keys(), ...next.keys()])].sort();
    const changes = paths.filter(isChanged)
      .map(path => ({ path, action: !previous.has(path) ? 'create' : !next.has(path) ? 'delete' : 'edit' }));
    const detailPrefetch = req.query.includeDiffs === 'details';
    const prefetch = detailPrefetch || req.query.includeDiffs === '1';
    const prefetchedDiffs: Record<string, ReturnType<typeof pageRunTextPatch>> = Object.create(null);
    if (prefetch) {
      const maxEdits = detailPrefetch ? RUN_DIFF_DETAILS_LINES : RUN_DIFF_PREFETCH_LINES;
      const deadline = performance.now() + (detailPrefetch ? 150 : 50);
      let bytes = 0;
      for (const change of changes.slice(0, 250)) {
        const timeLeft = Math.floor(deadline - performance.now());
        if (timeLeft < 1) break;
        const patch = patchFor(change.path, { maxEdits, timeout: Math.min(timeLeft, detailPrefetch ? 30 : 8) });
        if (!patch || patch.added + patch.removed > maxEdits) continue;
        const page = pageRunTextPatch(patch);
        const pageBytes = Buffer.byteLength(JSON.stringify(page));
        if (bytes + pageBytes > (detailPrefetch ? 2 * 1024 * 1024 : 256 * 1024)) continue;
        bytes += pageBytes;
        prefetchedDiffs[change.path] = page;
      }
    }
    return res.json({
      ...response,
      changes: changes.slice(0, 250), truncated: unknownBefore || unknownAfter || changes.length > 250,
      ...(prefetch ? { prefetchedDiffs } : {}),
    });
  } catch {
    if (path !== undefined) return res.status(409).json({ error: 'The saved source for this diff is unavailable.' });
    return res.json({ ...response, changes: [], sourceUnavailable: true });
  }
}

export async function setBuilderRunFeedback(req: Request, res: Response) {
  const requestId = req.params.requestId;
  let input;
  try { input = parseRunFeedback(req.body); }
  catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid feedback.' }); }
  const { feedback, reasons, comment } = input;
  if (!req.project || !req.userId || typeof requestId !== 'string' ||
      !/^[\w-]{1,128}$/.test(requestId) || !['like', 'dislike', null].includes(feedback)) {
    return res.status(400).json({ error: 'Invalid run feedback.' });
  }
  const actorKey = createHash('sha256').update(req.userId).digest('hex');
  const key = 'feedback.' + actorKey;
  const detailKey = 'feedbackDetails.' + actorKey;
  const updatedAt = new Date();
  const updated = await BuilderRunRevision.updateOne(
    { projectId: String(req.project.aiProjectId), requestId },
    feedback === null ? { $unset: { [key]: 1, [detailKey]: 1 }, $set: { feedbackUpdatedAt: updatedAt } } :
      { $set: { [key]: feedback, [detailKey]: { actorId: req.userId, reasons, comment, updatedAt }, feedbackUpdatedAt: updatedAt } },
  );
  if (!updated.matchedCount) return res.status(404).json({ error: 'Run not found.' });
  return res.json({ feedback });
}

// ==================================================================================
// READ FILTERED SOURCE BUNDLE (from the verified GCS checkpoint, without a runner)
// ==================================================================================
export async function getSourceBundle(req: Request, res: Response) {
  try {
    // @ts-ignore
    const projectMetadata = req.project;
    if (!projectMetadata) return res.status(404).json({ error: 'Project not found' });
    const bundle = await loadSavedSourceBundle(projectMetadata);
    res.setHeader('ETag', `"${bundle.generation}"`);
    return res.json(bundle);
  } catch (error: any) {
    if (error instanceof ProjectSourceError) return res.status(error.status).json({ error: error.message });
    console.error('[ProjectQueries] Error building source bundle:', error?.message || error);
    return res.status(500).json({ error: 'Failed to load project source.' });
  }
}

// ==================================================================================
// PUBLISH PROJECT
// ==================================================================================
export async function publishProject(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    // @ts-ignore
    const project = req.project;
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const aiProjectIdStr = project.aiProjectId.toString();

    if (project.status === 'creating' || project.status === 'restoring') {
      return res.status(409).json({ error: 'Cannot publish a project while it is being created or restored.' });
    }

    const { publishedSubdomain } = req.body;
    if (typeof publishedSubdomain !== 'string') {
      return res.status(400).json({ error: 'A subdomain is required to publish' });
    }

    const finalSubdomain = publishedSubdomain.toLowerCase().replace(/[^a-z0-9-]/g, '').substring(0, 50);
    if (finalSubdomain.length < 3) {
      return res.status(400).json({ error: 'Subdomain must be at least 3 characters' });
    }

    const conflict = await ProjectMetadata.findOne({
      publishedSubdomain: finalSubdomain,
      publishedUrl: { $type: 'string', $ne: '' },
      lastPublishedAt: { $exists: true, $ne: null },
      _id: { $ne: project._id }
    });
    if (conflict) {
      return res.status(409).json({
        error: 'Subdomain is already in use',
        suggestion: await generateSubdomainSuggestion(finalSubdomain)
      });
    }

    const publishedUrl = await PublishService.publishProject(aiProjectIdStr, userId, finalSubdomain);
    res.json({ success: true, message: 'Project published successfully', publishedUrl });

  } catch (error: any) {
    if (error instanceof PublishBusyError) return res.status(409).json({ error: error.message, code: 'PUBLISH_BUSY' });
    if (error instanceof PublicationLimitError) return res.status(403).json({ error: error.message, fields: { code: error.code } });
    console.error('[ProjectQueries] Error publishing project:', error);
    if (error instanceof SupabaseError || error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message, code: error.code });
    res.status(500).json({ error: 'Failed to publish project' });
  }
}

// ==================================================================================
// UPDATE PUBLISH VISIBILITY
// ==================================================================================
export async function updatePublishVisibility(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    // @ts-ignore
    const project = req.project;
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const { visibility, allowedMembers } = req.body;

    if (!visibility || !['public', 'workspace', 'selected'].includes(visibility)) {
      return res.status(400).json({ error: 'Invalid visibility. Must be: public, workspace, or selected' });
    }

    if (visibility === 'selected' && (!allowedMembers || !Array.isArray(allowedMembers) || allowedMembers.length === 0)) {
      return res.status(400).json({ error: 'allowedMembers array is required when visibility is "selected"' });
    }

    const updateData: any = { publishVisibility: visibility };
    if (visibility === 'selected') {
      updateData.publishAllowedMembers = allowedMembers;
    } else {
      updateData.publishAllowedMembers = [];
    }

    await ProjectMetadata.updateOne(
      { aiProjectId: project.aiProjectId },
      { $set: updateData }
    );

    console.log(`[ProjectQueries] ✅ Updated publish visibility for ${project.aiProjectId}: ${visibility}`);
    res.json({ success: true, visibility, allowedMembers: updateData.publishAllowedMembers });

  } catch (error: any) {
    console.error('[ProjectQueries] Error updating publish visibility:', error);
    res.status(500).json({ error: 'Failed to update visibility' });
  }
}

// ==================================================================================
// UNPUBLISH PROJECT
// ==================================================================================
export async function unpublishProject(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    // @ts-ignore
    const project = req.project;
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const aiProjectIdStr = project.aiProjectId.toString();

    if (!project.publishedUrl) {
      return res.status(400).json({ error: 'Project is not currently published' });
    }

    await PublishService.unpublishProject(aiProjectIdStr, project.publishedSubdomain);
    res.json({ success: true, message: 'Project unpublished successfully' });

  } catch (error: any) {
    console.error('[ProjectQueries] Error unpublishing project:', error);
    res.status(500).json({ error: 'Failed to unpublish project' });
  }
}

// ==================================================================================
// CHECK SUBDOMAIN AVAILABILITY
// ==================================================================================
export async function checkSubdomain(req: Request, res: Response) {
  try {
    const { subdomain, projectId } = req.query;

    if (!subdomain || typeof subdomain !== 'string') {
      return res.status(400).json({ error: 'subdomain query parameter is required' });
    }

    const slug = subdomain.toLowerCase().replace(/[^a-z0-9-]/g, '').substring(0, 50);
    if (slug.length < 3) {
      return res.json({ available: false, reason: 'Subdomain must be at least 3 characters' });
    }

    const excludeFilter: any = {};
    if (projectId && typeof projectId === 'string' && mongoose.Types.ObjectId.isValid(projectId)) {
      excludeFilter.aiProjectId = { $ne: new mongoose.Types.ObjectId(projectId) };
    }

    const existing = await ProjectMetadata.findOne({
      publishedSubdomain: slug,
      publishedUrl: { $type: 'string', $ne: '' },
      lastPublishedAt: { $exists: true, $ne: null },
      ...excludeFilter
    });
    if (existing) {
      let suggestion = slug;
      let suffix = 1;
      while (await ProjectMetadata.findOne({
        publishedSubdomain: suggestion,
        publishedUrl: { $type: 'string', $ne: '' },
        lastPublishedAt: { $exists: true, $ne: null },
        ...excludeFilter
      })) {
        suggestion = `${slug}-${suffix}`;
        suffix++;
      }
      return res.json({ available: false, suggestion });
    }

    res.json({ available: true });
  } catch (error: any) {
    console.error('[ProjectQueries] Error checking subdomain:', error);
    res.status(500).json({ error: 'Failed to check subdomain' });
  }
}

async function generateSubdomainSuggestion(base: string): Promise<string> {
  let suggestion = base;
  let suffix = 1;
  while (await ProjectMetadata.findOne({
    publishedSubdomain: suggestion,
    publishedUrl: { $type: 'string', $ne: '' },
    lastPublishedAt: { $exists: true, $ne: null }
  })) {
    suggestion = `${base}-${suffix}`;
    suffix++;
  }
  return suggestion;
}
