import { WebSocket } from 'ws';
import { Session } from '../../models.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { RemoteExecutionService } from '../../services/RemoteExecutionService.js';

export async function handleGetProjectFiles(
  ws: WebSocket,
  userId: string,
  connectionSessionId: string | null,
  shareTokenRole?: string | null
) {
  if (!connectionSessionId) return;
  try {
      const session = await Session.findById(connectionSessionId);
      if (!session) return;
      const project = await ProjectMetadata.findById(session.projectMetadataId);

      if (shareTokenRole) {
          const sessionProjectId = session.projectMetadataId?.toString();
          const shareProjectId = project?._id?.toString();
          if (!shareProjectId || !project) return;
      } else {
          const { hasAccess } = await checkProjectAccess(project, userId);
          if (!hasAccess) return;
      }

      const files = await RemoteExecutionService.getFileTree(project.aiProjectId.toString());
      ws.send(JSON.stringify({ type: 'projectfilesupdate', payload: files }));
  } catch (e) {
      console.error('[WebSocket] Error listing files:', e);
  }
}