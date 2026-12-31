import { createStorage } from '../local/storage.js';
// File: server/services/ScreenshotService.ts
import { RemoteExecutionService } from './RemoteExecutionService.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';

export class ScreenshotService {
  private static storage = createStorage();

  private static getBucketName(): string {
    return getProjectsBucketName();
  }

  /**
   * Captures a screenshot from the vite pod and uploads it to GCS.
   */
  static async captureAndUpload(aiProjectId: string): Promise<void> {
    console.log(`[ScreenshotService] 📸 Capturing screenshot for project ${aiProjectId}...`);

    try {
      // 1. Capture screenshot in the vite pod
      const screenshotResult = await RemoteExecutionService.captureScreenshot(aiProjectId);

      if (!screenshotResult.success || !screenshotResult.path) {
        throw new Error(`Screenshot capture failed: ${screenshotResult.error || 'No path returned'}`);
      }

      console.log(`[ScreenshotService] Screenshot captured at: ${screenshotResult.path}`);

      // 2. Download the screenshot from the pod
      const screenshotBuffer = await RemoteExecutionService.downloadFile(aiProjectId, screenshotResult.path);

      console.log(`[ScreenshotService] Screenshot downloaded: ${(screenshotBuffer.length / 1024).toFixed(2)} KB`);

      // 3. Upload to GCS
      await this.uploadToGCS(aiProjectId, screenshotBuffer);

      console.log(`[ScreenshotService] ✅ Screenshot uploaded to GCS`);

    } catch (error: any) {
      console.error(`[ScreenshotService] ❌ Failed to capture/upload screenshot:`, error.message);
      throw error;
    }
  }

  /**
   * Uploads screenshot buffer to GCS.
   */
  private static async uploadToGCS(aiProjectId: string, buffer: Buffer): Promise<void> {
    const bucket = this.storage.bucket(this.getBucketName());
    const fileName = `screenshots/${aiProjectId}/preview.jpg`;

    const file = bucket.file(fileName);

    // Upload with metadata
    await file.save(buffer, {
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'private, no-store' // The authenticated UI owns a URL-versioned session cache.
      }
    });

    console.log(`[ScreenshotService] ✅ Screenshot uploaded to GCS: ${fileName}`);
  }

  /**
   * Gets the API URL for a project's screenshot.
   * The actual image is streamed from GCS via the API endpoint.
   */
  static getScreenshotUrl(aiProjectId: string): string {
    return `/api/projects/${aiProjectId}/screenshot`;
  }

  /**
   * Marks that the project has a screenshot available.
   * The actual image will be streamed via the API endpoint.
   */
  static async markScreenshotAvailable(aiProjectId: string): Promise<void> {
    await ProjectMetadata.findOneAndUpdate(
      { aiProjectId },
      { hasScreenshot: true, updatedAt: new Date() }
    );
  }

  /**
   * Streams a project's screenshot from GCS.
   * Returns null if no screenshot exists.
   */
  static async streamScreenshot(aiProjectId: string, res: any): Promise<boolean> {
    const bucket = this.storage.bucket(this.getBucketName());
    const fileName = `screenshots/${aiProjectId}/preview.jpg`;

    const file = bucket.file(fileName);
    const [exists] = await file.exists();

    if (!exists) {
      return false;
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Vary', 'Authorization, Cookie');

    return new Promise((resolve) => {
      file.createReadStream()
        .on('error', (err) => {
          console.error('[ScreenshotService] Streaming error:', err);
          if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to stream screenshot' });
          }
          resolve(false);
        })
        .on('end', () => resolve(true))
        .pipe(res);
    });
  }
}
