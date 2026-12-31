import { storage, getBucketName, getCheckpointPrefix, INITIAL_TEMPLATE_CHECKPOINT_TITLE, Checkpoint } from './config.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { legacyStorageActors, projectStoragePrefix, requireStorageProject } from '../projectStorage.js';
import { getVerifiedRestoreArtifact, assertCheckpointId } from './restoreArtifact.js';

export async function listCheckpoints(userId: string, projectId: string): Promise<Checkpoint[]> {
  const project = await requireStorageProject(projectId);
  userId = project.userId;
  if (project.checkpoints?.length) {
    const checkpoints = project.checkpoints.filter(checkpoint => /^checkpoint-\d{10,20}$/.test(checkpoint.id))
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());
    return checkpoints.map((checkpoint, index) => ({
      id: checkpoint.id,
      timestamp: new Date(checkpoint.timestamp).toISOString(),
      name: checkpoint.title || (index === checkpoints.length - 1 ? INITIAL_TEMPLATE_CHECKPOINT_TITLE : 'Saved checkpoint'),
    }));
  }
  const prefix = getCheckpointPrefix(userId, projectId);
  
  try {
      const [files, , apiResponse] = await storage.bucket(getBucketName()).getFiles({ prefix, delimiter: '/' });
      
      const rawPrefixes = (apiResponse as any)?.prefixes || [];
      
      const fileDirectories = files.map(file => file.name.split('/')[3]).filter(Boolean);
      
      const directories = [...rawPrefixes.map((p: string) => p.split('/')[3]), ...fileDirectories].filter(Boolean);
      const uniqueCheckpoints = [...new Set(directories)]; 
      
      return uniqueCheckpoints
          .filter(name => name.startsWith('checkpoint-'))
          .map(name => {
              const timestampStr = name.replace('checkpoint-', '');
              const timestamp = parseInt(timestampStr);
              return {
                  id: name,
                  timestamp: new Date(timestamp).toISOString(),
                  name: 'Saved checkpoint'
              };
          })
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
          
  } catch (error) {
      console.error(`[CheckpointService] Failed to list checkpoints:`, error);
      return [];
  }
}

export async function deleteCheckpoint(userId: string, projectId: string, checkpointId: string): Promise<void> {
  assertCheckpointId(checkpointId);
  try {
      const projectMeta = await ProjectMetadata.findOne({ aiProjectId: projectId });
      if (projectMeta?.lastCheckpointId === checkpointId) throw new Error('Cannot delete the current recovery checkpoint. Save another version first.');
      if (projectMeta?.status === 'restoring') throw new Error('Wait for restoration to finish before deleting a checkpoint.');
      if (projectMeta && projectMeta.checkpoints && projectMeta.checkpoints.length > 0) {
          const sortedCheckpoints = [...projectMeta.checkpoints].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
          if (sortedCheckpoints[0].id === checkpointId) {
              console.warn(`[CheckpointService] ⚠️ Attempted to delete the initial checkpoint ${checkpointId}. Aborting.`);
              throw new Error("Cannot delete the initial template checkpoint.");
          }
      }

      await getVerifiedRestoreArtifact(userId, projectId, checkpointId);
      const project = await requireStorageProject(projectId);
      const actors = await legacyStorageActors(project);
      for (let offset = 0; offset < actors.length; offset += 8) {
        await Promise.all(actors.slice(offset, offset + 8).map(actor => storage.bucket(getBucketName()).deleteFiles({
          prefix: `${getCheckpointPrefix(actor, projectId)}${checkpointId}/`,
        })));
      }
      
      await ProjectMetadata.findOneAndUpdate(
          { aiProjectId: projectId },
          { $pull: { checkpoints: { id: checkpointId } } }
      );

      console.log(`[CheckpointService] 🗑️ Deleted checkpoint: ${checkpointId}`);
  } catch (error) {
      console.error(`[CheckpointService] Failed to delete checkpoint:`, error);
      throw error;
  }
}

export async function deleteProjectCheckpoints(_userId: string, projectId: string): Promise<void> {
  try {
      const project = await requireStorageProject(projectId);
      const actors = await legacyStorageActors(project);
      for (let offset = 0; offset < actors.length; offset += 8) {
        await Promise.all(actors.slice(offset, offset + 8).map(async actor => {
          await storage.bucket(getBucketName()).deleteFiles({ prefix: getCheckpointPrefix(actor, projectId) });
          await storage.bucket(getBucketName()).deleteFiles({ prefix: projectStoragePrefix(actor, projectId) });
        }));
      }
      
      console.log(`[CheckpointService] 🗑️ Deleted all checkpoints, source code, and internal previews for project: ${projectId}`);
  } catch (error) {
      console.error(`[CheckpointService] Error deleting project GCS data:`, error);
  }
}
