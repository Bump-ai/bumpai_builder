// File: server/controllers/projectController.ts
// Thin barrel file — delegates to extracted modules for maintainability.
// All original exports are preserved for backwards compatibility with route registration.

export { createProject, deleteProject } from './projectLifecycle.js';
export { getCheckpoints, restoreCheckpoint, deleteCheckpoint } from './checkpointController.js';
export { getChatImage, getGeneratedAsset, serveInternalPreview, getScreenshot, getScreenshotPublic } from './projectPreview.js';
export {
  getUserProjects,
  getProject,
  updateProject,
  archiveProject,
  restoreProject,
  getProjectTasks,
  readProjectFile,
  getSourceBundle,
  publishProject,
  updatePublishVisibility,
  unpublishProject,
  checkSubdomain
} from './projectQueries.js';
