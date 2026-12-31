import path from 'node:path';
import { ProjectImageService } from '../services/ProjectImageService.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';

export class ImportRemoteImageTool {
  name = 'import_remote_image';
  description = 'Verify and bundle an exact anonymous public raster image with this app. Use the returned publicUrl in source. Preserves real catalog/product/card/person imagery; never guess URLs or use invented replacements.';
  private readonly projectId: string;
  constructor(workingDir: string) { this.projectId = path.basename(workingDir).replace(/^project-/, ''); }
  toGeminiFunction() {
    return { name: this.name, description: this.description, parameters: {
      type: 'object', properties: { url: { type: 'string', description: 'The exact public PNG/JPEG/WebP/GIF/AVIF URL. No signed links, credentials or private endpoints.' } }, required: ['url'],
    } };
  }
  async execute(params: { url: string }, options?: { abortSignal?: AbortSignal }) {
    if (!params || typeof params.url !== 'string') throw new Error('An exact public image URL is required.');
    const image = await new ProjectImageService(RemoteExecutionService).importImage(this.projectId, params.url, { signal: options?.abortSignal });
    return { ...image, instruction: 'Use publicUrl in every intended source reference, then call build_project. This verifies the returned image bytes; confirm that the original depicts the requested subject and exact variant.' };
  }
}
