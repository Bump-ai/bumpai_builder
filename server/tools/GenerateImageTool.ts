import * as path from 'path';
import { Mutex } from 'async-mutex';
import { generateBuildAsset } from '../services/GeneratedAssetService.js';
import { sendToSession } from '../services/SocketManager.js';
import { advancedRequestManager } from '../ai-engine/index.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

interface GenerateImageParams {
  prompt: string;
  assetKey: string;
  purpose: string;
  operation?: 'generate' | 'edit';
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  altText?: string;
  sourcePath?: string;
  replacesPath?: string;
}

const projectImageQueues = new Map<string, Mutex>();
const MAX_IMAGES_PER_REQUEST = 8;

function queueFor(projectId: string): Mutex {
  const existing = projectImageQueues.get(projectId);
  if (existing) return existing;
  const created = new Mutex();
  projectImageQueues.set(projectId, created);
  return created;
}

export class GenerateImageTool {
  name = 'generate_image';
  description = 'Generate or creatively edit exactly one raster image when the creator requests it or app content needs it, at any stage. Prefer prepare_app_images for a coordinated initial zero-to-eight image decision. Build, database, authentication or UI-test repairs do not themselves justify new imagery. Use the returned publicUrl in the intended source. Preserve exact supplied and real catalog originals.';
  private projectId: string;
  private generatedCount = 0;
  public completedCount = 0;

  constructor(workingDir: string, private sessionId: string) {
    const folderName = path.basename(workingDir);
    this.projectId = folderName.replace('project-', '');
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'A precise prompt for a synthetic/decorative image or an explicitly requested creative edit. Preserve exact original imagery through import_remote_image instead. Avoid logos and readable text unless explicitly requested.',
          },
          assetKey: {
            type: 'string',
            description: 'A short semantic kebab-case role such as homepage-hero or campsite-gallery.',
          },
          purpose: {
            type: 'string',
            description: 'Where and why this image will be used in the application.',
          },
          operation: {
            type: 'string',
            enum: ['generate', 'edit'],
            description: 'Use edit only when sourcePath identifies an existing image whose composition should guide the result.',
          },
          aspectRatio: {
            type: 'string',
            enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
            description: 'Output aspect ratio chosen for the target UI placement.',
          },
          altText: {
            type: 'string',
            description: 'Concise accessible description for the generated image.',
          },
          sourcePath: {
            type: 'string',
            description: 'For edit operations, the existing runner path or root-relative public URL to use as image input.',
          },
          replacesPath: {
            type: 'string',
            description: 'Optional old public URL being replaced. This is metadata only; update source references after this tool returns.',
          },
        },
        required: ['prompt', 'assetKey', 'purpose'],
      },
    };
  }

  async execute(params: GenerateImageParams, options?: ToolCallOptions) {
    if (options?.abortSignal?.aborted) throw new Error('AbortError');
    if (params.operation === 'edit' && !params.sourcePath) {
      throw new Error('sourcePath is required when operation is edit.');
    }

    const mutex = queueFor(this.projectId);
    // Capture the user turn before queuing: each image has its own tool call,
    // but all images from this build belong in the same conversation card.
    const requestId = advancedRequestManager.getActiveRequests()
      .find(request => request.sessionId === this.sessionId)?.id
      || options?.toolCallId || `image-${Date.now()}`;
    if (this.generatedCount >= MAX_IMAGES_PER_REQUEST) {
      throw new Error(`A single user request can generate at most ${MAX_IMAGES_PER_REQUEST} images. Ask the user to start another request for more.`);
    }
    this.generatedCount += 1;
    return mutex.runExclusive(async () => {
      if (options?.abortSignal?.aborted) throw new Error('AbortError');
      const asset = await generateBuildAsset({
        aiProjectId: this.projectId,
        prompt: params.prompt,
        assetKey: params.assetKey,
        purpose: params.purpose,
        aspectRatio: params.aspectRatio,
        altText: params.altText,
        sourcePath: params.operation === 'edit' ? params.sourcePath : undefined,
        replacesPath: params.replacesPath,
        requestId,
        apiKey: process.env.GEMINI_API_KEY || '',
        onEvent: (event) => sendToSession(this.sessionId, { ...event, requestId }),
      });

      this.completedCount += 1;
      return {
        success: true,
        assetId: asset.id,
        assetKey: asset.assetKey,
        filePath: asset.publicPath,
        publicUrl: asset.publicUrl,
        altText: asset.altText,
        instruction: 'Update every intended JSX, CSS, or data reference to publicUrl before calling build_project. Do not overwrite or keep using the old stable URL.',
      };
    });
  }
}
