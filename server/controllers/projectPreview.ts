import { createStorage } from '../local/storage.js';
// File: server/controllers/projectPreview.ts
import { Request, Response } from 'express';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { previewInteractionsHtml, previewInteractionsPath } from '../agent/preview-interactions-html.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { ScreenshotService } from '../services/ScreenshotService.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';
import { readGeneratedAsset } from '../services/GeneratedAssetService.js';
import { resolveInternalPreviewPrefix, resolveRunPreviewPrefix } from '../services/projectStorage.js';

const storageClient = createStorage();

// ==================================================================================
// GET CHAT IMAGE (Stream from GCS)
// ==================================================================================
export async function getChatImage(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    // @ts-ignore
    const project = req.project;

    if (!project || !userId) {
      return res.status(404).json({ error: 'Project not found or unauthorized' });
    }

    const { imageName } = req.params;
    if (!imageName) return res.status(400).json({ error: 'Image name is required' });

    const aiProjectIdStr = project.aiProjectId.toString();
    const safeUserId = project.userId.replace(/\|/g, '_');
    const gcsPath = `projects/user-${safeUserId}/project-${aiProjectIdStr}/chat-images/${imageName}`;

    const bucketName = getProjectsBucketName();
    const bucket = storageClient.bucket(bucketName);
    const file = bucket.file(gcsPath);

    const [metadata] = await file.getMetadata();

    const imageNameStr = typeof imageName === 'string' ? imageName : (Array.isArray(imageName) ? imageName.join('.') : String(imageName));
    const ext = '.' + (imageNameStr.split('.').pop()?.toLowerCase() || '');
    const mimeMap: Record<string, string> = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
      '.pdf': 'application/pdf', '.csv': 'text/csv', '.txt': 'text/plain'
    };
    const storedType = String(metadata.contentType || '').split(';')[0].trim();
    const mimeType = Object.values(mimeMap).includes(storedType) ? storedType : mimeMap[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!mimeType.startsWith('image/')) res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');

    file.createReadStream()
      .on('error', (err) => {
        console.error('[ProjectPreview] Streaming error:', err);
        if (!res.headersSent) res.status(500).json({ error: 'Failed to stream image' });
      })
      .pipe(res);

  } catch (error: any) {
    if (error?.code === 404) return res.status(404).json({ error: 'Attachment not found in storage' });
    console.error('[ProjectPreview] Error fetching chat image:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to retrieve image' });
  }
}

// ==================================================================================
// GET GENERATED PLAN ASSET (Authenticated, project-scoped)
// ==================================================================================
export async function getGeneratedAsset(req: Request, res: Response) {
  try {
    const project = (req as any).project;
    const assetId = typeof req.params.assetId === 'string' ? req.params.assetId : '';
    if (!project || !assetId) return res.status(404).json({ error: 'Generated asset not found' });
    const asset = await readGeneratedAsset(String(project._id), assetId);
    if (!asset) return res.status(404).json({ error: 'Generated asset not found' });
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.end(asset.buffer);
  } catch (error) {
    console.error('[ProjectPreview] Error fetching generated asset:', error);
    return res.status(500).json({ error: 'Failed to retrieve generated asset' });
  }
}

// ==================================================================================
// SERVE INTERNAL PREVIEW (SPA files from GCS)
// Called by the preview domain Cloudflare Worker (e.g. sites.example.com) to serve preview SPAs.
// All files are served with correct MIME types inferred from file extension.
// ==================================================================================
export async function serveInternalPreview(req: Request, res: Response) {
  try {
    const projectId = req.params.projectId;
    const token = req.query.token as string;

    const { filePath: reqFilePath } = req.params;

    if (token) {
      const maxAge = req.shareTokenRole === 'viewer' ? 604800 : 3600;
      res.setHeader(
        'Set-Cookie',
        `preview_token_${projectId}=${token}; Path=/; HttpOnly; SameSite=None; Max-Age=${maxAge}; Secure; Partitioned`
      );
      // A top-level preview opened with its access token must survive an
      // external sign-in redirect, which returns without the token query.
      if (req.query.bump_auth_test === '1' || req.headers['sec-fetch-dest'] === 'document') {
        res.append('Set-Cookie', `bump_auth_preview_${projectId}=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure`);
      }
    }

    // Look up the project by metadata _id (GCS buckets use aiProjectId, not metadata projectId)
    const projectMeta = await ProjectMetadata.findById(projectId).select('aiProjectId userId').lean();
    if (!projectMeta || !projectMeta.aiProjectId) {
      return res.status(404).send('Project not found.');
    }
    const aiProjectIdStr = (projectMeta as any).aiProjectId.toString();

    // Ensure wildcardPath is always a string for Express 5 params
    const wildcardPath = Array.isArray(reqFilePath) ? reqFilePath.join('/') : (reqFilePath || 'index.html');
    if (`/${wildcardPath}` === previewInteractionsPath) {
      return res.set('Cache-Control', 'private, no-store').sendFile(resolve('public/preview-interactions.js'));
    }

    let filePath = wildcardPath.replace(/\.\./g, '');
    if (filePath === '' || filePath === '/') filePath = 'index.html';

    const bucketName = getProjectsBucketName();
    const bucket = storageClient.bucket(bucketName);
    const gcsPrefix = typeof req.query.previewId === 'string'
      ? await resolveRunPreviewPrefix(aiProjectIdStr, req.query.previewId)
      : await resolveInternalPreviewPrefix(aiProjectIdStr, bucket);
    if (!gcsPrefix) return res.status(404).send('Saved run preview not found.');
    let gcsObjectPath = `${gcsPrefix}${filePath}`;

    let file = bucket.file(gcsObjectPath);
    let [exists] = await file.exists();

    // Fallback to index.html for SPA routing
    if (!exists && !filePath.match(/\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|webp|avif|map)$/i)) {
      gcsObjectPath = `${gcsPrefix}index.html`;
      filePath = 'index.html';
      file = bucket.file(gcsObjectPath);
      [exists] = await file.exists();
    }

    if (!exists) {
      return res.status(404).send('Preview not found or not built yet.');
    }

    const [metadata] = await file.getMetadata();

    // ✅ CRITICAL: Determine content-type by file extension, NOT GCS metadata.
    // GCS may store wrong contentType (e.g., "application/json" for .js files).
    const mimeMap: Record<string, string> = {
      '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript',
      '.css': 'text/css', '.json': 'application/json',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
      '.webp': 'image/webp', '.avif': 'image/avif',
      '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.eot': 'application/vnd.ms-fontobject',
      '.map': 'application/json'
    };
    const ext = '.' + (filePath.split('.').pop()?.toLowerCase() || '');
    const correctContentType = mimeMap[ext] || metadata.contentType || 'application/octet-stream';
    res.setHeader('Content-Type', correctContentType);

    // Private preview responses must never enter a shared CDN cache or remain
    // available from a browser cache after the preview JWT/session expires.
    // Published apps use their own controller and may still cache immutable
    // assets; this route is exclusively for private Builder previews.
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'GET' && req.headers['sec-fetch-dest'] === 'iframe' && ext === '.html') {
      await pipeline(file.createReadStream(), previewInteractionsHtml(), res);
      return;
    }

    if (metadata.contentEncoding) res.setHeader('Content-Encoding', metadata.contentEncoding);
    if (metadata.contentLength) res.setHeader('Content-Length', String(metadata.contentLength));

    file.createReadStream({ decompress: false })
      .on('error', (err) => {
        console.error('[ProjectPreview] Error streaming internal preview:', err);
        if (!res.headersSent) res.status(500).send('Error streaming file');
      })
      .pipe(res);

  } catch (error) {
    console.error('[ProjectPreview] Serve internal preview error:', error);
    res.status(500).send('Internal Server Error');
  }
}

// ==================================================================================
// GET SCREENSHOT (Stream from GCS) - Requires auth
// ==================================================================================
export async function getScreenshot(req: Request, res: Response) {
  try {
    // @ts-ignore
    const project = req.project;

    if (!project) {
      return res.status(404).json({ error: 'Project not found or unauthorized' });
    }

    const aiProjectIdStr = project.aiProjectId.toString();

    const streamed = await ScreenshotService.streamScreenshot(aiProjectIdStr, res);

    if (!streamed) {
      // No screenshot exists - return 404
      if (!res.headersSent) {
        res.status(404).json({ error: 'Screenshot not found. Build the project first.' });
      }
    }
  } catch (error: any) {
    console.error('[ProjectPreview] Error fetching screenshot:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to retrieve screenshot' });
  }
}

// ==================================================================================
// GET SCREENSHOT PUBLIC (No auth required - for public profile pages)
// ==================================================================================
export async function getScreenshotPublic(req: Request, res: Response) {
  try {
    const { aiProjectId } = req.params;
    if (!aiProjectId) return res.status(400).json({ error: 'aiProjectId is required' });

    const project = await ProjectMetadata.findOne({
      aiProjectId,
      status: 'active',
      publishVisibility: 'public',
      lastPublishedAt: { $exists: true, $ne: null },
      publishedUrl: { $exists: true, $nin: [null, ''] },
    }).select('aiProjectId');
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const aiProjectIdStr = project.aiProjectId.toString();
    const streamed = await ScreenshotService.streamScreenshot(aiProjectIdStr, res);

    if (!streamed) {
      if (!res.headersSent) {
        res.status(404).json({ error: 'Screenshot not found' });
      }
    }
  } catch (error: any) {
    console.error('[ProjectPreview] Error fetching public screenshot:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to retrieve screenshot' });
  }
}
