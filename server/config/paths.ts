import * as path from 'path';

// "DATA_ROOT" is set in your k8s/main-app.yaml to "/mnt/data/projects"
// Locally, it defaults to the folder next to Web-App
export const DATA_ROOT = process.env.DATA_ROOT || path.resolve(process.cwd(), '..', 'generated_projects');

export const PROJECTS_ROOT = DATA_ROOT;

export const TEMPLATES_ROOT = process.env.NODE_ENV === 'production'
  ? path.join('/mnt/data/templates') // In cloud, we uploaded templates here
  : path.resolve(process.cwd(), '..', 'templates'); // Locally

// ✅ NEW: Centralized Uploads Directory
// In Prod: /mnt/data/uploads
// In Dev:  ./uploads
export const UPLOADS_ROOT = process.env.BUMP_LOCAL_MODE === 'true' && process.env.NODE_ENV !== 'production'
  ? process.env.BUMP_LOCAL_UPLOADS_ROOT || path.join(process.cwd(), '.local', 'data', 'uploads')
  : process.env.NODE_ENV === 'production'
  ? '/mnt/data/uploads'
  : path.join(process.cwd(), 'uploads');

console.log(`[Config] Data Root: ${DATA_ROOT}`);
console.log(`[Config] Templates Root: ${TEMPLATES_ROOT}`);
console.log(`[Config] Uploads Root: ${UPLOADS_ROOT}`);
