import { createStorage } from '../../local/storage.js';
import { getProjectsBucketName } from '../../utils/runtimeStorageConfig.js';

export const storage = createStorage();
export { INITIAL_TEMPLATE_CHECKPOINT_TITLE } from './starter.js';

export function getBucketName(): string {
    return getProjectsBucketName();
}

export function getCheckpointPrefix(userId: string, projectId: string): string {
    const safeUserId = userId.replace(/\|/g, '_');
    return `checkpoints/user-${safeUserId}/project-${projectId}/`;
}

export interface Checkpoint {
  id: string;
  timestamp: string;
  name: string;
}
