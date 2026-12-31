import { createStorage, objectReadUrl } from '../local/storage.js';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { recordPageView } from '../services/projectTraffic.js';
import { RedisRateLimitStore } from '../middleware/RedisRateLimitStore.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import mongoose from 'mongoose';
import { requireWorkerOriginSignature } from '../middleware/workerOriginAuth.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';
import { isLocalMode } from '../local/config.js';
import { localProviderMode } from '../local/provider.js';
import { getVerifiedRestoreArtifact } from '../services/checkpoints/restoreArtifact.js';

const router = express.Router();

router.get('/health', (_req, res) => res.json({ status: 'ok', ...(isLocalMode() ? { localProviderMode: localProviderMode() } : {}) }));

router.use(requireWorkerOriginSignature);

const analyticsLimiter = rateLimit({
  windowMs: 60_000, limit: 3_000,
  store: process.env.REDIS_URI ? new RedisRateLimitStore(process.env.REDIS_URI, 'rate-limit:published-analytics:') : undefined,
  keyGenerator: req => String(req.query.projectId || '').slice(0, 24),
});
router.post('/published-analytics', (req, res, next) => {
  if (typeof req.query.projectId !== 'string' || !/^[a-f0-9]{24}$/i.test(req.query.projectId)) { res.sendStatus(400); return; }
  next();
}, analyticsLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const project = await ProjectMetadata.findOne({
    aiProjectId: req.query.projectId, status: { $ne: 'deleted' }, visitorAnalyticsEnabled: { $ne: false },
    publishedEnvironment: (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase(),
    publishedUrl: { $type: 'string', $ne: '' }, lastPublishedAt: { $type: 'date' },
    $or: [{ publishVisibility: 'public' }, { publishVisibility: { $exists: false } }],
  }).select('_id').lean();
  if (!project) { res.sendStatus(404); return; }
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); }
  catch { res.sendStatus(400); return; }
  await recordPageView(String(project._id), event?.view, event?.agent || '', event?.country || '');
  res.status(204).end();
});

/**
 * PUBLIC endpoint: Returns the visibility setting for a published project.
 * Called by the Cloudflare Worker to determine if auth is required.
 * This endpoint does NOT check user identity - it only returns the visibility setting.
 * Mounted BEFORE requireAuth middleware so it's publicly accessible.
 */
router.get('/published-access', async (req, res) => {
  try {
    const projectId = req.query.projectId;
    if (!projectId || typeof projectId !== 'string') {
      return res.status(400).json({ error: 'Invalid project ID' });
    }

    if (mongoose.connection.readyState !== 1) {
      const uri = process.env.MONGODB_URI || process.env.DATABASE_URL;
      if (!uri) throw new Error('MONGODB_URI not set');
      await mongoose.connect(uri);
    }

    const db = mongoose.connection.db;
    if (!db) throw new Error('Database not connected');

    const projectsCollection = db.collection('projectmetadatas');

    let aiProjectIdObj: any = projectId;
    try {
      aiProjectIdObj = new mongoose.Types.ObjectId(projectId);
    } catch {
    }

    const project = await projectsCollection.findOne({
      aiProjectId: aiProjectIdObj,
      status: { $ne: 'deleted' },
      publishedEnvironment: (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase(),
      publishedUrl: { $type: 'string', $ne: '' },
      lastPublishedAt: { $exists: true, $ne: null }
    });
    if (!project) {
      return res.status(404).json({ error: 'Published project not found' });
    }

    const visibility = project.publishVisibility || 'public';
    return res.json({ visibility, allowed: visibility === 'public', analyticsEnabled: project.visitorAnalyticsEnabled !== false });

  } catch (error: any) {
    console.error('[PublishedAccess] ❌ Error:', error);
    res.status(503).json({ error: 'Published access lookup unavailable' });
  }
});

/**
 * PUBLIC endpoint: Looks up a project ID by its published subdomain.
 * Called by the Cloudflare Worker to route custom subdomain traffic.
 */
router.get('/subdomain-lookup', async (req, res) => {
  try {
    const subdomain = req.query.subdomain;
    if (!subdomain || typeof subdomain !== 'string') {
      return res.status(400).json({ error: 'subdomain parameter required' });
    }

    if (mongoose.connection.readyState !== 1) {
      const uri = process.env.MONGODB_URI || process.env.DATABASE_URL;
      if (!uri) throw new Error('MONGODB_URI not set');
      await mongoose.connect(uri);
    }

    const project = await ProjectMetadata.findOne({
      publishedSubdomain: subdomain.toLowerCase(),
      status: { $ne: 'deleted' },
      publishedEnvironment: (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase(),
      publishedUrl: { $type: 'string', $ne: '' },
      lastPublishedAt: { $exists: true, $ne: null },
    }).lean();
    if (!project) {
      return res.status(404).json({ projectId: null });
    }

    res.json({ projectId: project.aiProjectId.toString() });
  } catch (error: any) {
    console.error('[SubdomainLookup] ❌ Error:', error);
    res.status(500).json({ projectId: null });
  }
});

function normalizePublishedObjectPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048) return null;
  if (/[\u0000-\u001f\u007f\\]/.test(value) || /%[0-9a-f]{2}/i.test(value) || value.startsWith('/')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

function requiredPublishedBucket(): string {
  const bucket = process.env.GCP_PUBLISHED_BUCKET_NAME || process.env.PUBLISHED_BUCKET_NAME;
  if (!bucket) throw new Error('Published bucket is not configured');
  return bucket;
}

async function signedPublishedObject(objectName: string): Promise<{
  url: string;
  generation: string;
  cacheControl: string;
  contentType: string;
} | null> {
  const file = createStorage().bucket(requiredPublishedBucket()).file(objectName);
  try {
    const [metadata] = await file.getMetadata();
    const url = await objectReadUrl(file, Date.now() + 60_000);
    return {
      url,
      generation: String(metadata.generation || ''),
      cacheControl: metadata.cacheControl || 'public, max-age=300',
      contentType: metadata.contentType || 'application/octet-stream'
    };
  } catch (error: any) {
    if (error?.code === 404) return null;
    throw error;
  }
}

router.get('/published-object', async (req, res) => {
  try {
    const projectId = req.query.projectId;
    const objectPath = normalizePublishedObjectPath(req.query.objectPath);
    if (typeof projectId !== 'string' || !mongoose.Types.ObjectId.isValid(projectId) || !objectPath) {
      return res.status(400).json({ error: 'Invalid object request' });
    }
    const project = await ProjectMetadata.findOne({
      aiProjectId: new mongoose.Types.ObjectId(projectId),
      status: { $ne: 'deleted' },
      publishedEnvironment: (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase(),
      publishedSubdomain: { $type: 'string', $ne: '' },
      publishedUrl: { $type: 'string', $ne: '' },
      lastPublishedAt: { $exists: true, $ne: null }
    }).select('publishedSubdomain').lean();
    if (!project?.publishedSubdomain) return res.status(404).json({ error: 'Published object not found' });

    const signed = await signedPublishedObject(`project-${project.publishedSubdomain}/${objectPath}`);
    if (!signed) return res.status(404).json({ error: 'Published object not found' });
    res.set('Cache-Control', 'private, no-store').json(signed);
  } catch {
    res.status(503).json({ error: 'Published object lookup unavailable' });
  }
});

router.get('/published-apex-object', async (req, res) => {
  try {
    const objectPath = normalizePublishedObjectPath(req.query.objectPath);
    const prefix = process.env.STATIC_APEX_PREFIX;
    if (!objectPath || !prefix || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*\/$/.test(prefix) || prefix.includes('..')) {
      return res.status(400).json({ error: 'Invalid apex object request' });
    }
    const signed = await signedPublishedObject(`${prefix}${objectPath}`);
    if (!signed) return res.status(404).json({ error: 'Apex object not found' });
    res.set('Cache-Control', 'private, no-store').json(signed);
  } catch {
    res.status(503).json({ error: 'Apex object lookup unavailable' });
  }
});

router.get('/prewarm-template/:type', async (req, res) => {
  try {
    const type = req.params.type; // 'mobile' or 'vite'
    const bucketName = getProjectsBucketName();
    
    const fallbackTemplatePath = type === 'mobile'
        ? `templates/expo-app-template.tar.gz`
        : `templates/react-vite-template.tar.gz`;
    const storage = createStorage();
    const bucket = storage.bucket(bucketName);
    
    const fileToDownload = bucket.file(fallbackTemplatePath);

    const downloadUrl = await objectReadUrl(fileToDownload, Date.now() + 15 * 60 * 1000);

    res.redirect(302, downloadUrl);
  } catch (e) {
    console.error("[Internal Prewarm ZIP Endpoint] Error:", e);
    res.status(500).send("Internal Error");
  }
});

router.get('/project-zip/:projectId', async (req, res) => {
  try {
    const projectId = req.params.projectId;
    const secret = req.query.secret;
    const type = req.query.type; // 'mobile' or undefined (vite)
    if (!projectId || !secret) return res.status(400).send("Missing parameters");

    const project = await ProjectMetadata.findOne({ aiProjectId: projectId }).select('+agentSecret');
    if (!project || project.agentSecret !== secret) return res.status(403).send("Forbidden");

    const safeUserId = project.userId.replace(/\|/g, '_');
    const bucketName = getProjectsBucketName();
    
    const isMobile = type === 'mobile';
    const projectZipPath = `projects/user-${safeUserId}/project-${projectId}/project.tar.gz`;
    const fallbackTemplatePath = isMobile 
        ? `templates/expo-app-template.tar.gz` 
        : `templates/react-vite-template.tar.gz`;

    const storage = createStorage();
    const bucket = storage.bucket(bucketName);
    
    let fileToDownload = !isMobile && project.lastCheckpointId
      ? (await getVerifiedRestoreArtifact(project.userId, project.aiProjectId.toString(), project.lastCheckpointId)).file
      : bucket.file(projectZipPath);

    let useTemplate = isMobile;
    if (!isMobile) {
        const [exists] = await fileToDownload.exists().catch(() => [false]);
        if (!exists) useTemplate = true;
    }

    if (useTemplate) {
        fileToDownload = bucket.file(fallbackTemplatePath);
    }

    const downloadUrl = await objectReadUrl(fileToDownload, Date.now() + 15 * 60 * 1000);

    res.redirect(302, downloadUrl);
  } catch (e) {
    console.error("[Internal ZIP Endpoint] Error:", e);
    res.status(500).send("Internal Error");
  }
});

export default router;
