import { WebSocket } from 'ws';
import * as path from 'path';
import { Session } from '../../models.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { registerClient, unregisterClient, getSessionGenerationState } from '../../services/SocketManager.js';
import { loadRunActivities } from '../../chat-history.js';
import { ViteServerManager } from '../../services/vite/ViteServerManager.js';
import { RemoteExecutionService } from '../../services/RemoteExecutionService.js';
import { GENERATED_PROJECTS_ROOT } from '../../utils/pathUtils.js';
import { getRuntimeSetting } from '../../utils/runtimeStorageConfig.js';
import { getPlanAssetState } from '../../services/GeneratedAssetService.js';
import { isLocalMode } from '../../local/config.js';
import { normalizeModelId } from '../../config/llm_models.js';

export async function handleRegister(
  ws: WebSocket,
  data: any,
  userId: string,
  podId: string,
  viteServerManager: ViteServerManager,
  setKeepAlive: (interval: NodeJS.Timeout) => void,
  shareTokenRole?: string | null,
  shareTokenProjectId?: string | null,
  _connectionId?: string,
): Promise<string | null> {
  const sessionId = data.sessionId;
  console.log(`[WebSocket][${podId}] 📝 Registering Session: ${sessionId}`);

  if (!sessionId || typeof sessionId !== 'string') {
    return null;
  }

  try {
    const session = await Session.findById(sessionId);
    if (!session) {
      console.error(`[WebSocket] ❌ Session not found: ${sessionId}`);
      ws.send(JSON.stringify({ type: 'error', code: 'SESSION_NOT_FOUND', message: 'Session not found' }));
      return null;
    }

    const project = await ProjectMetadata.findById(session.projectMetadataId).select('+agentSecret');
    if (!project) {
      console.error(`[WebSocket] ❌ Project metadata missing for session: ${sessionId}`);
      ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found' }));
      return null;
    }

    if (project.status === 'deleted') {
      console.warn(`[WebSocket] ⚠️ Attempted access to deleted project: ${project._id}`);
      ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_DELETED', message: 'This project has been deleted.' }));
      return null;
    }

    if (shareTokenRole) {
      if (!shareTokenProjectId || String(project._id) !== shareTokenProjectId) {
        console.warn(`[WebSocket] Share token project scope violation for session ${sessionId}`);
        ws.send(JSON.stringify({ type: 'error', code: 'SHARE_SCOPE_VIOLATION', message: 'Unauthorized access' }));
        return null;
      }
    } else {
      const { hasAccess } = await checkProjectAccess(project, userId);
      if (!hasAccess) {
        console.warn(`[WebSocket] ⛔ Ownership violation. User ${userId} tried to access project ${project._id}`);
        ws.send(JSON.stringify({ type: 'error', code: 'OWNERSHIP_VIOLATION', message: 'Unauthorized access' }));
        return null;
      }
    }

    const connectionSessionId = sessionId;
    await registerClient(connectionSessionId, ws);
    if (ws.readyState !== WebSocket.OPEN) {
      unregisterClient(connectionSessionId, ws);
      return null;
    }

    // Replay after subscribing so events saved between HTTP hydration and the
    // live connection are covered. The client deduplicates by persisted step ID.
    const { isAiActive, activeRequest } = await getSessionGenerationState(connectionSessionId);
    if (activeRequest) {
      await loadRunActivities(connectionSessionId, activeRequest.requestId).then(activities => {
        if (ws.readyState === WebSocket.OPEN && activities.length) {
          ws.send(JSON.stringify({ type: 'active_run_history', requestId: activeRequest.requestId, activities }));
        }
      }).catch(error => console.warn('[Builder] Could not replay active run history:', error));
    }

    if (project.planningStatus && project.planningStatus !== 'idle') {
      const assetState = await getPlanAssetState(String(project._id), project.planningRevision || undefined).catch(() => ({ assets: [], batch: undefined }));
      ws.send(JSON.stringify({
        type: 'plan_state',
        planState: {
          status: project.planningStatus,
          prompt: project.planningPrompt || '',
          connectorIds: project.planningConnectorIds,
          questions: project.planningQuestions || [],
          answers: project.planningAnswers || {},
          plan: project.planningPlan || null,
          revision: project.planningRevision || 0,
          model: normalizeModelId(project.planningModel),
          generatedAssets: assetState.assets,
          assetBatch: assetState.batch,
        },
        mode: project.planningStatus === 'building' ? 'build' : 'plan',
      }));
    }

    // The browser renews project presence over HTTP for both WS and SSE, and
    // requests background allocation once per visit after bootstrap. Transport
    // reconnects alone must never wake a runner released for prompt inactivity.
    if (isLocalMode() || process.env.RUNNER_POOL_V2 === 'true') {
      return connectionSessionId;
    }

    const interval = setInterval(async () => {
      viteServerManager.keepAlive(project.aiProjectId.toString());
    }, 13000);
    setKeepAlive(interval);

    if (isAiActive) {
      console.log(`[WebSocket] Reconnecting to active request (Session: ${connectionSessionId})`);
      if (activeRequest) {
        ws.send(JSON.stringify({
          type: 'request_status',
          requestId: activeRequest.requestId,
          data: { status: activeRequest.status, metadata: { buildDetected: activeRequest.buildDetected } }
        }));
      }

      ws.send(JSON.stringify({ type: 'status_update', status: 'AI working... (Preview paused)' }));
    } else if (project.status === 'restoring') {
      console.log(`[WebSocket] ⏳ Reconnected while project is restoring. Skipping Vite start.`);
      // We don't start the server because the background process is currently wiping/extracting files.
    } else if (project.status !== 'creating') {
      try {
        const fullPath = path.join(GENERATED_PROJECTS_ROOT, project.projectPath);

        console.log(`[WebSocket] 🚀 Triggering Pod Wakeup/Start for Project: ${project.aiProjectId}`);

        await viteServerManager.startServer(
          fullPath,
          project.aiProjectId.toString(),
          connectionSessionId,
          {
            silent: false,
            broadcastUrl: false // Handled manually below to include isAlreadyRunning
          },
          project._id.toString()
        );

        // ✅ RE-FETCH PROJECT TO GET LATEST POD ID (In case startServer claimed a new one)
        const updatedProject = await ProjectMetadata.findById(project._id).select('activeVitePodId');
        const activeVitePodId = updatedProject?.activeVitePodId || project.activeVitePodId;

        if (project.hasSuccessfulBuild) {
          console.log(`[WebSocket] ⚡ Project has build. Triggering remote Vite start...`);

          try {
            const startResult = await RemoteExecutionService.startVite(project.aiProjectId.toString());
            const isAlreadyRunning = startResult.status === 'already_running';

            if (!isAlreadyRunning) {
              ws.send(JSON.stringify({ type: 'server_restarting' }));
            }

            const isCloud = process.env.NODE_ENV === 'production';
            const devDomain = getRuntimeSetting('DEV_SERVER_DOMAIN', 'localhost');
            const projectIdStr = project.aiProjectId.toString();

            const publicUrl = isCloud
              ? (activeVitePodId
                ? `https://pw-vite-${activeVitePodId.toLowerCase()}.${devDomain}`
                : `https://proj-${projectIdStr.toLowerCase()}.${devDomain}`)
              : viteServerManager.getProjectUrl(projectIdStr) || '';

            if (publicUrl) {
              console.log(`[WebSocket] 🔗 Sending Preview URL: ${publicUrl}`);
              ws.send(JSON.stringify({ type: 'preview_url_update', url: publicUrl, isAlreadyRunning }));
            }
          } catch (remoteErr) {
            console.error(`[WebSocket] ⚠️ Failed to start remote Vite (non-fatal):`, remoteErr);
          }
        } else {
          console.log(`[WebSocket] 🆕 Fresh Project. Pod ready, waiting for first build.`);
        }

        const files = await RemoteExecutionService.getFileTree(project.aiProjectId.toString());
        ws.send(JSON.stringify({ type: 'projectfilesupdate', payload: files }));

      } catch (e) {
        console.error('[WebSocket] ❌ Failed during post-register startup:', e);
      }
    }

    return connectionSessionId;
  } catch (err) {
    console.error('[WebSocket] 💥 Critical Registration Error:', err);
    ws.send(JSON.stringify({ type: 'error', message: 'Registration failed' }));
    return null;
  }
}
