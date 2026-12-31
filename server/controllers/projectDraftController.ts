import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { Session, type ChatMessage } from '../models.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';
import { activeRequests } from '../ai-engine/index.js';
import { clearGlobalAiActiveState, getSessionGenerationState, sendToSession, setGlobalAiActiveState } from '../services/SocketManager.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { draftRunnerReady, finishDirectCodeBatch, persistProjectDraft, refreshProjectDraft, saveDirectCodeEdit } from '../services/ProjectDraftService.js';
import { isGenerationShutdownStarted, trackGeneration } from '../services/generationLifecycle.js';
import { editablePath } from '../agent/live-project.js';
import { sanitizeGenerationDiagnostic } from '../ai-engine/generationFailure.js';
import { recordRunnerPrompt } from '../services/runners/RunnerPresenceService.js';
import { parsePreviewTextEdit, planPreviewTextEdits } from '../services/PreviewTextEdit.js';

export async function saveProjectFile(req: Request, res: Response) {
  const startedAt = new Date();
  const project = req.project;
  if (!project || !['owner', 'admin', 'editor'].includes(req.userProjectRole || '')) return res.status(403).json({ error: 'Editing requires project editor access.' });
  if (isGenerationShutdownStarted() || !draftRunnerReady(project)) return res.status(409).json({ error: 'Your workspace is not ready to save yet. Your editor draft is kept; try saving again when it connects.' });
  const { path, content, expectedContent, visualEdit, visualEdits } = req.body || {};
  const rawEdits = visualEdits ?? (visualEdit === undefined ? [] : [visualEdit]);
  if (!Array.isArray(rawEdits) || rawEdits.length > 10 || (visualEdits !== undefined && !rawEdits.length)) return res.status(400).json({ error: 'Send between one and ten text changes.' });
  const edits = rawEdits.map(parsePreviewTextEdit).filter(edit => edit !== null);
  if (edits.length !== rawEdits.length) return res.status(400).json({ error: 'Choose valid text changes.' });
  if (!edits.length && (!editablePath(path) || typeof content !== 'string' || typeof expectedContent !== 'string' || Buffer.byteLength(content) > 1024 * 1024 || Buffer.byteLength(expectedContent) > 1024 * 1024)) return res.status(400).json({ error: 'Choose a text source file of at most 1 MiB.' });
  const session = await Session.findOne({ project: project.aiProjectId }).sort({ updatedAt: -1 }).select('_id').lean();
  if (!session) return res.status(409).json({ error: 'Open the Builder before editing.' });
  const sessionId = session._id.toString();
  if (activeRequests.has(sessionId)) return res.status(409).json({ error: 'Wait for the agent to stop before saving code.' });
  const controller = new AbortController();
  activeRequests.set(sessionId, controller);
  let acquired = false;
  let savedToRunner = false;
  let visualRunId: string | undefined;
  let previewPublished = false;
  try {
    acquired = await setGlobalAiActiveState(sessionId, 'active');
    if (!acquired) return res.status(409).json({ error: 'Wait for the current edit to finish before saving.' });
    const aiProjectId = String(project.aiProjectId);
    const identity = await RemoteExecutionService.getControlIdentity(aiProjectId);
    const post = (endpoint: string, body: unknown, timeout = 5000) => fetch(`${identity.baseUrl}/_agent/fs/${endpoint}`, {
      method: 'POST', headers: { ...identity.headers, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    if (!edits.length) {
      const edit = { path, content, expectedContent };
      if (isGenerationShutdownStarted()) return res.status(409).json({ error: 'Your workspace is shutting down. Your editor draft is retained.' });
      const { response, durable } = await trackGeneration(saveDirectCodeEdit(aiProjectId, sessionId, edit, () => post('save', edit, 10_000)));
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { error?: string } | null;
        return res.status(response.status === 409 ? 409 : response.status < 500 ? 400 : 503)
          .json({ error: result?.error || 'Source could not be saved.' });
      }
      savedToRunner = true;
      sendToSession(sessionId, { type: 'project_file_changed', path, projectId: aiProjectId });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, durable, content });
    }
    if (process.env.RUNNER_POOL_V2 === 'true' && !await recordRunnerPrompt(String(project._id))) return res.status(409).json({ error: 'The live preview is saving. Try again shortly.' });
    const changes = edits.length ? await planPreviewTextEdits(async <T>(endpoint: string, body: unknown) => {
      const response = await post(endpoint, body);
      if (!response.ok) throw new Error('Live source could not be read.');
      return await response.json() as T;
    }, edits) : [{ path, content, expectedContent, indices: [] as number[] }];
    if (!changes) return res.status(422).json({ error: 'A text change could not be matched to one source location. Ask Bump to apply the changes.' });
    await finishDirectCodeBatch(aiProjectId, sessionId);
    const before = edits.length ? await persistProjectDraft(aiProjectId, sessionId).catch(() => undefined) : undefined;
    const applied: Array<{ index: number; path: string }> = [];
    let error: string | undefined;
    for (const { path, content, expectedContent, indices } of changes) {
      const response = await post('save', { path, content, expectedContent }, 10_000).catch(() => null);
      if (!response?.ok) {
        const result = await response?.json().catch(() => null) as { error?: string } | null;
        error = result?.error || 'Source could not be saved.';
        if (!savedToRunner) return res.status(response ? (response.status === 409 ? 409 : 400) : 503).json({ error });
        break;
      }
      savedToRunner = true;
      for (const index of indices) applied.push({ index, path });
      sendToSession(sessionId, { type: 'project_file_changed', path, projectId: aiProjectId });
    }
    const title = 'Fast Visual Edit';
    const after = await persistProjectDraft(aiProjectId, sessionId, edits.length ? title : undefined).catch(() => undefined);
    const durable = Boolean(after);
    if (applied.length) {
      const stamp = new Date();
      const id = randomUUID();
      const requestId = 'visual-edit-' + id;
      const literal = (value: string) => JSON.stringify(value).replace(/[\\`*_{}\[\]<>|~]/g, '\\$&');
      const summary = `**${title}**\n\n` + applied.sort((a, b) => a.index - b.index).map(item => {
        const edit = edits[item.index];
        return 'Changed ' + literal(edit.before) + ' to ' + literal(edit.after) + ' in ' + literal(item.path) + '.';
      }).join('\n\n');
      const changedFiles = [...new Set(applied.map(item => item.path))].map(path => ({ path, action: 'edit', timestamp: stamp }));
      const savedRun = await BuilderRunRevision.create({ projectId: aiProjectId, sessionId, requestId, title,
        beforeCheckpointId: before?.checkpointId, afterCheckpointId: after?.checkpointId, sourceRevision: after?.revision,
        startedAt, finishedAt: stamp, outcome: 'completed', creditsUsed: 0,
      }).catch(() => undefined);
      if (savedRun) visualRunId = requestId;
      const userMessage: ChatMessage = { stepId: 'protected-build-' + requestId, requestId: visualRunId,
        role: 'human', content: 'Visual edit', timestamp: stamp, authorId: req.userId };
      const reply: ChatMessage = { stepId: 'fast-' + requestId, requestId: visualRunId, role: 'assistant', content: summary, timestamp: stamp };
      const steps: ChatMessage[] = savedRun ? [
        { stepId: 'edits-' + requestId, requestId, role: 'status', content: 'Visual source changes', edits: changedFiles, timestamp: stamp },
        ...changedFiles.map(({ path }): ChatMessage => ({ requestId, role: 'status', content: 'Edited ' + path,
          status: 'completed', timestamp: stamp, isToolCall: true })),
      ] : [];
      const messages = [userMessage, ...steps, reply];
      const chat = [
        { id: userMessage.stepId, sender: 'user', kind: 'message', text: userMessage.content, replayRestricted: true, authorId: req.userId },
        ...(savedRun ? [{ id: 'edits-' + requestId, sender: 'ai', kind: 'edits', text: '', edits: changedFiles }] : []),
        { id: reply.stepId, sender: 'ai', kind: 'message', text: summary },
      ];
      try {
        await Session.updateOne({ _id: session._id }, { $push: { chatHistory: { $each: messages } }, $set: { lastUpdated: stamp } });
        sendToSession(sessionId, { type: 'visual_edit_saved', requestId: visualRunId,
          runCard: savedRun ? { title, savedSource: Boolean(after?.checkpointId && after.checkpointId !== before?.checkpointId) } : undefined,
          messages: chat.map(message => ({ ...message, requestId: visualRunId, timestamp: stamp.toISOString() })),
        });
      } catch { error ??= 'The text was saved, but the chat entry could not be recorded.'; }
      if (visualRunId && after?.revision) {
        // Keep the source lock until this revision has its own preview. A later
        // save can then start without replacing the source for this card.
        previewPublished = await trackGeneration(refreshProjectDraft(aiProjectId, {
          requestId: visualRunId, sourceEditOwner: controller,
        })).catch(() => false);
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, durable, ...(edits.length ? { applied, error, path: applied[0]?.path,
      ...(visualEdit ? { content: changes[0].content } : {}) } : { content }) });
  } catch {
    return res.status(503).json({ error: 'The live runner could not save this file. Your editor draft is retained.' });
  } finally {
    if (activeRequests.get(sessionId) === controller) activeRequests.delete(sessionId);
    if (acquired) await clearGlobalAiActiveState(sessionId);
    if (!previewPublished && savedToRunner && (edits.length || !project.hasSuccessfulBuild)) {
      void trackGeneration(refreshProjectDraft(String(project.aiProjectId), { force: true, requestId: visualRunId })).catch(() => {});
    }
  }
}

export async function getProjectDiagnostics(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  const project = req.project;
  if (!project || !draftRunnerReady(project)) return res.json({ status: 'sleeping', errors: [] });
  try {
    const check = await RemoteExecutionService.checkLiveProject(String(project.aiProjectId));
    if (check.unavailable) return res.json({ status: 'checking', errors: [] });
    const storedError = project.draftBuildErrorRevision === check.revision ? project.draftBuildError : null;
    if (!check.success || storedError) {
      // Another tab (or Main pod) can own a run while this editor still looks idle.
      const session = await Session.findOne({ project: project.aiProjectId }).sort({ updatedAt: -1 }).select('_id').lean();
      if (session && (await getSessionGenerationState(String(session._id))).isAiActive) {
        return res.json({ status: 'checking', errors: [] });
      }
    }
    return res.json({ status: !check.success || storedError ? 'error' : 'healthy', revision: check.revision,
      errors: [...check.errors, ...(storedError ? [storedError] : [])].slice(0, 10).map(error => sanitizeGenerationDiagnostic(error).slice(0, 4000)) });
  } catch { return res.json({ status: 'unavailable', errors: [] }); }
}
