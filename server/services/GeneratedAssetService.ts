import { imageProviderUsage } from '../billing/imagePricing.js';
import { createStorage } from '../local/storage.js';
import { createHash, randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import sharp from 'sharp';
import { isDeterministicLocalProvider } from '../local/provider.js';
import GeneratedAsset, { type IGeneratedAsset } from '../models/GeneratedAsset.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';
import { RemoteExecutionService } from './RemoteExecutionService.js';
import {
  generatedAssetExtension,
  generatedAssetPublicPath,
  normalizeGeneratedImageSourcePath,
  sanitizeGeneratedAssetKey,
} from './generatedAssetPaths.js';

export { generatedAssetPublicPath, normalizeGeneratedImageSourcePath, sanitizeGeneratedAssetKey } from './generatedAssetPaths.js';

export const IMAGE_GENERATION_MODEL = 'gemini-3.1-flash-lite-image';
export const MAX_ASSETS_PER_BATCH = 8;

const storage = createStorage();

export interface ClientGeneratedAsset {
  id: string;
  origin?: 'plan' | 'build';
  requestId?: string;
  batchId: string;
  assetKey: string;
  title: string;
  prompt: string;
  purpose: string;
  route?: string;
  altText?: string;
  aspectRatio?: string;
  status: IGeneratedAsset['status'];
  url?: string;
  publicPath?: string;
  publicUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  error?: string;
  sequence: number;
  total: number;
  createdAt: string;
}

export interface AssetBatchState {
  id: string;
  status: 'queued' | 'generating' | 'completed' | 'failed' | 'cancelled';
  total: number;
  completed: number;
  error?: string;
}

export interface AssetGenerationEvent {
  type: 'asset_batch_started' | 'asset_started' | 'asset_generated' | 'asset_generation_failed' | 'asset_batch_completed';
  origin: 'plan' | 'build';
  batchId: string;
  asset?: ClientGeneratedAsset;
  total?: number;
  completed?: number;
  error?: string;
}

export interface BuildImageGenerationOptions {
  aiProjectId: string;
  prompt: string;
  assetKey: string;
  title?: string;
  purpose: string;
  aspectRatio?: string;
  altText?: string;
  sourcePath?: string;
  replacesPath?: string;
  requestId?: string;
  batchId?: string;
  sequence?: number;
  total?: number;
  completedBefore?: number;
  apiKey: string;
  onEvent?: (event: AssetGenerationEvent) => void;
}

function featureEnabled(): boolean {
  return process.env.ENABLE_PLAN_IMAGE_GENERATION !== 'false';
}

function mimeTypeForPath(filePath: string): string {
  const normalized = filePath.toLowerCase().split('?')[0];
  if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) return 'image/jpeg';
  if (normalized.endsWith('.webp')) return 'image/webp';
  if (normalized.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

function publicUrlForPath(publicPath?: string): string | undefined {
  if (!publicPath?.startsWith('public/')) return undefined;
  return `/${publicPath.slice('public/'.length)}`;
}

function projectObjectPath(
  project: { aiProjectId: { toString(): string }; userId: string },
  batchId: string,
  assetId: string,
  mimeType = 'image/png',
): string {
  const safeUserId = project.userId.replace(/[^a-zA-Z0-9_.-]/g, '_');
  return `projects/user-${safeUserId}/project-${project.aiProjectId.toString()}/generated-assets/${batchId}/${assetId}.${generatedAssetExtension(mimeType)}`;
}

function clientAsset(doc: IGeneratedAsset | Record<string, any>, projectId: string): ClientGeneratedAsset {
  const id = String((doc as any)._id || (doc as any).id);
  return {
    id,
    origin: doc.origin || 'plan',
    requestId: doc.requestId || undefined,
    batchId: String(doc.batchId),
    assetKey: String(doc.assetKey),
    title: String(doc.title),
    prompt: String(doc.prompt),
    purpose: String(doc.purpose),
    route: doc.route || undefined,
    altText: doc.altText || undefined,
    aspectRatio: doc.aspectRatio || undefined,
    status: doc.status,
    url: doc.status === 'ready' ? `/api/projects/${projectId}/generated-assets/${id}` : undefined,
    publicPath: doc.publicPath || undefined,
    publicUrl: publicUrlForPath(doc.publicPath),
    mimeType: doc.mimeType || undefined,
    width: doc.width || undefined,
    height: doc.height || undefined,
    error: doc.error || undefined,
    sequence: Number(doc.sequence),
    total: Number(doc.total),
    createdAt: new Date(doc.createdAt || Date.now()).toISOString(),
  };
}

export async function getBuildAssets(projectId: string, requestIds: string[]): Promise<ClientGeneratedAsset[]> {
  if (requestIds.length === 0) return [];
  const docs = await GeneratedAsset.find({ projectId, requestId: { $in: requestIds }, origin: 'build', status: { $ne: 'superseded' } })
    .sort({ createdAt: 1, _id: 1 }).lean();
  return docs.map(doc => clientAsset(doc, projectId));
}

/** Reuse an image only within the same request; checkpoint restores never pull in later-turn assets. */
export async function getReusableBuildAsset(
  aiProjectId: string, requestId: string, assetKey: string, prompt: string,
): Promise<ClientGeneratedAsset | null> {
  const project = await ProjectMetadata.findOne({ aiProjectId }).select('_id');
  if (!project) return null;
  const doc = await GeneratedAsset.findOne({
    projectId: project._id,
    origin: 'build',
    requestId,
    assetKey: sanitizeGeneratedAssetKey(assetKey),
    prompt: prompt.trim(),
    status: 'ready',
  }).sort({ createdAt: -1 });
  if (!doc?.storagePath || !doc.publicPath) return null;
  const [buffer] = await storage.bucket(getProjectsBucketName()).file(doc.storagePath).download();
  await RemoteExecutionService.writeBase64File(aiProjectId, doc.publicPath, buffer.toString('base64'));
  return clientAsset(doc, String(project._id));
}

export async function getPlanAssetState(projectId: string, planRevision?: number): Promise<{ assets: ClientGeneratedAsset[]; batch?: AssetBatchState }> {
  const query: Record<string, unknown> = {
    projectId,
    status: { $ne: 'superseded' },
    origin: { $ne: 'build' },
  };
  if (typeof planRevision === 'number') query.planRevision = planRevision;
  const docs = await GeneratedAsset.find(query).sort({ planRevision: -1, sequence: 1 }).lean();
  const latestRevision = typeof planRevision === 'number'
    ? planRevision
    : docs.reduce((max, doc) => Math.max(max, Number(doc.planRevision)), 0);
  const latest = docs.filter((doc) => Number(doc.planRevision) === latestRevision);
  const assets = latest.map((doc) => clientAsset(doc, projectId));
  const first = latest[0];
  if (!first) return { assets: [] };
  const completed = latest.filter((asset) => asset.status === 'ready').length;
  const failed = latest.some((asset) => asset.status === 'failed');
  const total = Number(first.total);
  return {
    assets,
    batch: {
      id: String(first.batchId),
      status: failed ? 'failed' : completed >= total ? 'completed' : 'generating',
      total,
      completed,
    },
  };
}

export async function generateOneImage(
  prompt: string,
  apiKey: string,
  aspectRatio?: string,
  sourceImage?: { buffer: Buffer; mimeType: string },
  assetId?: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  if (isDeterministicLocalProvider()) {
    const hue = parseInt(createHash('sha256').update(prompt).digest('hex').slice(0, 4), 16) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="hsl(${hue},45%,92%)"/><circle cx="310" cy="275" r="150" fill="hsl(${hue},55%,45%)"/><path d="M0 550L250 300L470 480L650 250L800 430V600H0Z" fill="hsl(${(hue + 55) % 360},35%,30%)"/></svg>`;
    return { buffer: await sharp(Buffer.from(svg)).png().toBuffer(), mimeType: 'image/png' };
  }
  const ai = new GoogleGenAI({ apiKey });
  const contents = sourceImage
    ? [{
        role: 'user',
        parts: [
          { inlineData: { data: sourceImage.buffer.toString('base64'), mimeType: sourceImage.mimeType } },
          { text: prompt },
        ],
      }]
    : prompt;
  const response = await ai.models.generateContent({
    model: IMAGE_GENERATION_MODEL,
    contents: contents as any,
    config: {
      responseModalities: ['IMAGE'],
      imageConfig: {
        aspectRatio: aspectRatio || '1:1',
        imageSize: '1K',
      },
    } as any,
  });
  const parts = response.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((part: any) => part?.inlineData?.data);
  const inlineData = imagePart?.inlineData;
  const data = inlineData?.data;
  if (assetId) {
    const providerUsage = imageProviderUsage(response.usageMetadata, typeof data === 'string');
    await GeneratedAsset.updateOne({ _id: assetId }, { $set: { providerUsage } });
  }
  if (typeof data !== 'string') throw new Error('Gemini returned no image data.');
  return {
    buffer: Buffer.from(data, 'base64'),
    mimeType: inlineData?.mimeType || 'image/png',
  };
}

export async function markProjectAssetsSuperseded(projectId: string): Promise<void> {
  await GeneratedAsset.updateMany({
    projectId,
    origin: { $ne: 'build' },
    status: { $in: ['queued', 'generating', 'ready'] },
  }, { $set: { status: 'superseded' } });
}

export async function generateBuildAsset(options: BuildImageGenerationOptions): Promise<ClientGeneratedAsset> {
  const {
    aiProjectId,
    prompt,
    assetKey,
    purpose,
    aspectRatio,
    altText,
    sourcePath,
    replacesPath,
    requestId,
    apiKey,
    onEvent,
  } = options;
  if (!featureEnabled()) throw new Error('Image generation is disabled.');
  if (!apiKey && !isDeterministicLocalProvider()) throw new Error('The platform Gemini image-generation key is unavailable.');
  if (!prompt.trim()) throw new Error('An image prompt is required.');

  const project = await ProjectMetadata.findOne({ aiProjectId }).select('_id aiProjectId userId planningRevision');
  if (!project) throw new Error('Project not found while generating a Build image.');

  // Tool calls get separate batches; prepared catalog images share the batch
  // supplied by their caller so chat can show one evolving gallery.
  const batchId = options.batchId || randomUUID();
  const sequence = options.sequence ?? 0;
  const total = options.total ?? 1;
  const completedBefore = options.completedBefore ?? 0;
  const managedBatch = Boolean(options.batchId);
  const normalizedSourcePath = sourcePath ? normalizeGeneratedImageSourcePath(sourcePath) : undefined;
  let sourceImage: { buffer: Buffer; mimeType: string } | undefined;
  if (normalizedSourcePath) {
    const sourceBase64 = await RemoteExecutionService.readFile(aiProjectId, normalizedSourcePath, 'base64');
    const buffer = Buffer.from(sourceBase64, 'base64');
    if (buffer.byteLength > 10 * 1024 * 1024) throw new Error('The source image exceeds the 10MB editing limit.');
    sourceImage = { buffer, mimeType: mimeTypeForPath(normalizedSourcePath) };
  }

  const asset = await GeneratedAsset.create({
    projectId: project._id,
    userId: project.userId,
    origin: 'build',
    requestId,
    batchId,
    planRevision: project.planningRevision || 0,
    assetKey: sanitizeGeneratedAssetKey(assetKey),
    title: options.title?.trim().slice(0, 160) || purpose.trim().slice(0, 160) || 'Generated image',
    prompt: prompt.trim(),
    purpose: purpose.trim() || 'Build-mode generated image',
    altText: altText?.trim(),
    aspectRatio,
    sourcePath: normalizedSourcePath,
    replacesPath: replacesPath?.trim(),
    status: 'generating',
    generationModel: IMAGE_GENERATION_MODEL,
    sequence,
    total,
    usedInBuild: false,
  });
  if (!managedBatch) onEvent?.({ type: 'asset_batch_started', origin: 'build', batchId, total, completed: 0 });
  onEvent?.({ type: 'asset_started', origin: 'build', batchId, asset: clientAsset(asset, String(project._id)), total, completed: completedBefore });

  try {
    const generated = await generateOneImage(prompt.trim(), apiKey, aspectRatio, sourceImage, String(asset._id));
    const sha256 = createHash('sha256').update(generated.buffer).digest('hex');
    const publicPath = generatedAssetPublicPath(assetKey, sha256, generated.mimeType);
    const storagePath = projectObjectPath(project, batchId, String(asset._id), generated.mimeType);
    await storage.bucket(getProjectsBucketName()).file(storagePath).save(generated.buffer, {
      resumable: false,
      metadata: { contentType: generated.mimeType, cacheControl: 'private, max-age=3600' },
    });
    await GeneratedAsset.updateOne({ _id: asset._id }, {
      $set: { storagePath, publicPath, mimeType: generated.mimeType, sha256 },
    });
    await RemoteExecutionService.writeBase64File(aiProjectId, publicPath, generated.buffer.toString('base64'));
    const updated = await GeneratedAsset.findByIdAndUpdate(asset._id, {
      status: 'ready',
      storagePath,
      publicPath,
      mimeType: generated.mimeType,
      sha256,
      usedInBuild: true,
    }, { new: true });
    if (!updated) throw new Error('Generated image metadata could not be finalized.');
    const result = clientAsset(updated, String(project._id));
    onEvent?.({ type: 'asset_generated', origin: 'build', batchId, asset: result, total, completed: completedBefore + 1 });
    if (!managedBatch) onEvent?.({ type: 'asset_batch_completed', origin: 'build', batchId, total, completed: completedBefore + 1 });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Image generation failed.';
    const failed = await GeneratedAsset.findByIdAndUpdate(asset._id, { status: 'failed', error: message }, { new: true });
    onEvent?.({
      type: 'asset_generation_failed',
      origin: 'build',
      batchId,
      asset: failed ? clientAsset(failed, String(project._id)) : undefined,
      total,
      completed: completedBefore,
      error: message,
    });
    if (!managedBatch) onEvent?.({ type: 'asset_batch_completed', origin: 'build', batchId, total, completed: completedBefore, error: message });
    throw error;
  }
}

export async function readGeneratedAsset(projectId: string, assetId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const asset = await GeneratedAsset.findOne({ _id: assetId, projectId, status: 'ready' }).lean();
  if (!asset?.storagePath) return null;
  const [buffer] = await storage.bucket(getProjectsBucketName()).file(asset.storagePath).download();
  return { buffer, mimeType: asset.mimeType || 'image/png' };
}
