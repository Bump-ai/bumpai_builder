import WebsiteImport from '../../models/WebsiteImport.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';

/** A reviewed import supplies its own original imagery, including a valid empty image set. */
export async function prepareWebsiteReferenceBuild(projectId: string, importId: string, hasSuccessfulBuild: boolean) {
  const approved = await WebsiteImport.findOne({ _id: importId, projectId, status: 'ready', expiresAt: { $gt: new Date() } }).select('_id');
  if (!approved) throw new Error('The approved website reference is unavailable. Review the import before building.');
  if (!hasSuccessfulBuild) {
    await ProjectMetadata.updateOne({ aiProjectId: projectId, 'initialBuildImages.completedAt': { $exists: false } }, { $set: {
      initialBuildImages: { completedAt: new Date(), reason: 'Use the approved website reference images. Do not generate replacement images for this import.', generated: [] },
    } });
  }
}
