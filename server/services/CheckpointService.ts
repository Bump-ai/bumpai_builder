// File: server/services/CheckpointService.ts
import { createCheckpoint, createInitialTemplateCheckpoint } from './checkpoints/create.js';
import { restoreLegacyCheckpoint } from './checkpoints/restore.js';
import { listCheckpoints, deleteCheckpoint, deleteProjectCheckpoints } from './checkpoints/manage.js';
import { Checkpoint } from './checkpoints/config.js';

export type { Checkpoint };

export class CheckpointService {
  public static async createInitialTemplateCheckpoint(userId: string, aiProjectId: string, sessionId: string, templateType: string = 'react-vite') {
    return createInitialTemplateCheckpoint(userId, aiProjectId, sessionId, templateType);
  }

  public static async createCheckpoint(userId: string, projectId: string, aiProjectId: string, sessionId?: string, options?: { closeCodeBatch?: boolean }) {
    return createCheckpoint(userId, projectId, aiProjectId, sessionId, options);
  }

  public static async restoreCheckpoint(userId: string, projectId: string, checkpointId: string): Promise<void> {
    return restoreLegacyCheckpoint(userId, projectId, checkpointId);
  }

  public static async listCheckpoints(userId: string, projectId: string): Promise<Checkpoint[]> {
    return listCheckpoints(userId, projectId);
  }

  public static async deleteCheckpoint(userId: string, projectId: string, checkpointId: string): Promise<void> {
    return deleteCheckpoint(userId, projectId, checkpointId);
  }

  public static async deleteProjectCheckpoints(userId: string, projectId: string): Promise<void> {
    return deleteProjectCheckpoints(userId, projectId);
  }
}

