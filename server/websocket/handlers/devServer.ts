import { WebSocket } from 'ws';
import * as path from 'path';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { hasBuiltProjectPreview } from '../../services/checkpoints/starter.js';
import { activeRequests } from '../../ai-engine/index.js';
import { ViteServerManager } from '../../services/vite/ViteServerManager.js';
import { RemoteExecutionService } from '../../services/RemoteExecutionService.js';
import { GENERATED_PROJECTS_ROOT } from '../../utils/pathUtils.js';
import { requestRunnerForBuilder } from '../../services/runners/RunnerRequestService.js';
import { getRuntimeSetting } from '../../utils/runtimeStorageConfig.js';
import { isLocalMode } from '../../local/config.js';
import { localRunnerRuntime } from '../../local/runnerRuntime.js';
import { Session } from '../../models.js';

export async function handleStartDevServer(
  ws: WebSocket,
  data: any,
  userId: string,
  connectionSessionId: string | null,
  viteServerManager: ViteServerManager,
  shareTokenRole?: string | null
) {
  const { projectId, sessionId } = data.payload || {};
  console.log(`[WebSocket] ▶️ Manual Dev Server Start Request for ${projectId}`);
  
  if (!projectId || typeof projectId !== 'string' || !sessionId || typeof sessionId !== 'string') return;
  if (connectionSessionId && connectionSessionId !== sessionId) return;

  if (shareTokenRole === 'viewer') {
    console.warn(`[WebSocket] ⛔ Share token viewer tried to start dev server on project ${projectId}.`);
    ws.send(JSON.stringify({ type: 'error', code: 'ROLE_VIOLATION', message: 'Viewers are not allowed to start dev servers.' }));
    return;
  }
  
  if (activeRequests.has(sessionId)) {
     console.log(`[WebSocket] ⏳ Skipping manual start (AI is active).`);
     return; 
  }

  try {
     const project = await ProjectMetadata.findById(projectId).select('+agentSecret');
     if (!project) {
       ws.send(JSON.stringify({ type: 'error', code: 'PROJECT_NOT_FOUND', message: 'Project not found' }));
       return;
     }
     const { hasAccess, role } = await checkProjectAccess(project, userId);

     if (hasAccess) {
         if (role === 'viewer') return;
         const session = await Session.findById(sessionId).select('projectMetadataId');
         if (!session || String(session.projectMetadataId) !== String(project._id)) return;
         if (project.status === 'creating' || project.status === 'restoring') return;

         if (isLocalMode()) {
             const aiProjectId = project.aiProjectId.toString();
             const reused = localRunnerRuntime.getStatus(aiProjectId) === 'READY';
             ws.send(JSON.stringify({ type: 'pod_status', status: 'booting' }));
             const identity = await localRunnerRuntime.ensureReady(aiProjectId);
             ws.send(JSON.stringify({ type: 'pod_status', status: 'ready' }));
             ws.send(JSON.stringify({ type: 'runner_status_update', state: 'ready', reused, previewUrl: identity.publicUrl }));
             ws.send(JSON.stringify({ type: 'preview_url_update', url: identity.publicUrl, isAlreadyRunning: reused }));
             const files = await RemoteExecutionService.getFileTree(aiProjectId);
             ws.send(JSON.stringify({ type: 'projectfilesupdate', payload: files }));
             return;
         }

         if (process.env.RUNNER_POOL_V2 === 'true') {
             const background = data.payload?.background === true;
             if (background && !hasBuiltProjectPreview(project)) return;
             // Preview/edit explicitly sends background=false, passive editor opens send true.
             // Submitted and resumed builds omit the flag, including clients from before this release.
             const allocation = await requestRunnerForBuilder(project, userId, sessionId, {
               background, build: data.payload?.background === undefined,
             });
             ws.send(JSON.stringify({
                 type: 'runner_status_update',
                 requestId: allocation.request.requestId,
                 state: allocation.draining ? 'draining' : allocation.request.state.toLowerCase(),
                 background,
                 queuePosition: allocation.queuePosition,
                 reused: allocation.reused,
                 previewUrl: allocation.previewUrl
             }));
             return;
         }

         const fullPath = path.join(GENERATED_PROJECTS_ROOT, project.projectPath);

         await viteServerManager.startServer(
             fullPath, 
             project.aiProjectId.toString(), 
             sessionId, 
             { silent: false, broadcastUrl: false }, // Handled manually below to include isAlreadyRunning
             project._id.toString()
         );

         // ✅ RE-FETCH PROJECT TO GET LATEST POD ID
         const updatedProject = await ProjectMetadata.findById(projectId).select('activeVitePodId');
         const activeVitePodId = updatedProject?.activeVitePodId || project.activeVitePodId;

         if (project.hasSuccessfulBuild) {
            try {
                const startResult = await RemoteExecutionService.startVite(project.aiProjectId.toString());
                const isAlreadyRunning = startResult.status === 'already_running';

                if (!isAlreadyRunning) {
                    ws.send(JSON.stringify({ type: 'server_restarting' }));
                }

                const isCloud = process.env.NODE_ENV === 'production';
                const devDomain = getRuntimeSetting('DEV_SERVER_DOMAIN', 'localhost');
                const publicUrl = isCloud
                    ? (activeVitePodId
                        ? `https://pw-vite-${activeVitePodId.toLowerCase()}.${devDomain}`
                        : `https://proj-${project.aiProjectId.toString().toLowerCase()}.${devDomain}`)
                    : viteServerManager.getProjectUrl(project.aiProjectId.toString()) || '';

                if (publicUrl) {
                    ws.send(JSON.stringify({ type: 'preview_url_update', url: publicUrl, isAlreadyRunning }));
                }
            } catch (remoteErr) {
                console.error(`[WebSocket] ⚠️ Failed to start remote Vite (non-fatal):`, remoteErr);
            }
         }
         
         const files = await RemoteExecutionService.getFileTree(project.aiProjectId.toString());
         ws.send(JSON.stringify({ type: 'projectfilesupdate', payload: files }));
     }
  } catch (e) {
      if (data.payload?.background === true) {
          ws.send(JSON.stringify({ type: 'runner_background_unavailable' }));
          return;
      }
      console.error('[WebSocket] ❌ Manual start failed:', e);
      const capacityError = e instanceof Error && e.message.startsWith('The local limit of ');
      ws.send(JSON.stringify({
        type: 'error',
        code: capacityError ? 'RUNNER_CAPACITY' : 'RUNNER_START_FAILED',
        message: capacityError ? e.message : 'The preview environment could not start. Please retry your build.',
      }));
  }
}
