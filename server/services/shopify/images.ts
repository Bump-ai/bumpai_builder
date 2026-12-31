import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import GeneratedAsset from '../../models/GeneratedAsset.mongoose.js';
import { createStorage } from '../../local/storage.js';
import { getProjectsBucketName } from '../../utils/runtimeStorageConfig.js';
import { downloadPublicImage, validateWebsiteImage, RemoteImageImportError, REMOTE_IMAGE_LIMITS } from '../RemoteImageImportService.js';
import { shopifyFail, type shopifySession } from './connection.js';
import { AppDatabaseError } from '../app-database/config.js';

const source = z.union([
  z.strictObject({ assetId: z.string().regex(/^[a-f0-9]{24}$/), alt: z.string().max(512).optional() }),
  z.strictObject({ attachment: z.string().regex(/^[a-f0-9]{32}-[A-Za-z0-9._-]{1,120}$/), alt: z.string().max(512).optional() }),
  z.strictObject({ filePath: z.string().max(512).regex(/^(?:\/app\/)?(?:public\/|src\/assets\/|qa-media\/|\.bumpai\/attachments\/)[A-Za-z0-9_./-]+\.(?:png|jpe?g|webp|gif|avif)$/i).refine(value => !value.split('/').some(part => part === '..' || part === '.')), alt: z.string().max(512).optional() }),
  z.strictObject({ url: z.url().max(4096).refine(value => value.startsWith('https://')), alt: z.string().max(512).optional() }),
]);
export const shopifyImagesInput = z.strictObject({
  productId: z.string().regex(/^gid:\/\/shopify\/Product\/[0-9]+$/), images: z.array(source).min(1).max(10),
});
type Admin = NonNullable<Awaited<ReturnType<typeof shopifySession>>>['admin'];
type Media = { id: string; fileStatus: string; image?: { url: string; altText?: string } | null };
const selection = 'id fileStatus ... on MediaImage { image { url altText } }';

async function imageBytes(project: IProjectMetadata, image: z.infer<typeof source>) {
  const signal = AbortSignal.timeout(20_000);
  if ('url' in image) return downloadPublicImage(image.url, { signal });
  if ('assetId' in image) {
    const asset = await GeneratedAsset.findOne({ _id: image.assetId, projectId: project._id, status: 'ready' }).select('storagePath').lean();
    if (!asset?.storagePath) throw shopifyFail('The generated image is unavailable in this project.', 404);
    return storedImage(asset.storagePath, signal);
  }
  if ('filePath' in image) {
    const { RemoteExecutionService } = await import('../RemoteExecutionService.js');
    const buffer = await RemoteExecutionService.downloadFile('project-' + String(project.aiProjectId), image.filePath.replace(/^\/app\//, ''), REMOTE_IMAGE_LIMITS.maxBytes);
    return validateWebsiteImage(buffer, undefined, signal);
  }
  const key = `projects/user-${project.userId.replace(/\|/g, '_')}/project-${project.aiProjectId}/chat-images/${image.attachment}`;
  return storedImage(key, signal);
}

async function storedImage(key: string, signal: AbortSignal) {
  const file = createStorage().bucket(getProjectsBucketName()).file(key);
  const [metadata] = await file.getMetadata();
  if (!Number.isFinite(Number(metadata.size)) || Number(metadata.size) > REMOTE_IMAGE_LIMITS.maxBytes)
    throw shopifyFail('The attached image is too large. Use an image under 10 MB.', 422);
  const [buffer] = await file.download();
  return validateWebsiteImage(buffer, metadata.contentType, signal);
}

async function findFile(admin: Admin, filename: string) {
  const data = await admin<{ files: { nodes: Media[] } }>(
    `query ShopifyProductImage($query:String!){files(first:2,query:$query){nodes{${selection}}}}`, { query: `filename:${filename}` });
  if (data.files.nodes.length > 1) throw shopifyFail('Multiple matching uploads were found. Review the product images in Shopify.', 409);
  return data.files.nodes[0];
}

async function uploadFile(admin: Admin, filename: string, image: Awaited<ReturnType<typeof imageBytes>>, alt?: string) {
  const data = await admin<{ stagedUploadsCreate: {
    stagedTargets: { url: string; resourceUrl: string; parameters: { name: string; value: string }[] }[];
    userErrors: unknown[];
  } }>('mutation ShopifyImageUpload($input:[StagedUploadInput!]!){stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}} userErrors{field message}}}',
  { input: [{ filename, mimeType: image.mimeType, httpMethod: 'POST', resource: 'IMAGE', fileSize: String(image.buffer.length) }] });
  const target = data.stagedUploadsCreate.stagedTargets[0];
  if (data.stagedUploadsCreate.userErrors.length || !target) throw shopifyFail('Shopify could not prepare this image upload. Check product and file permissions.', 422);
  // Upload only to a provider-issued Shopify storage destination. Never send Admin authorization with the file.
  const destination = new URL(target.url);
  if (destination.protocol !== 'https:' || destination.username || destination.password ||
    !/^(?:storage\.googleapis\.com|[a-z0-9.-]+\.storage\.googleapis\.com|[a-z0-9.-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com|[a-z0-9.-]+\.shopify(?:cdn)?\.com)$/.test(destination.hostname))
    throw shopifyFail('Shopify returned an unsupported upload destination.', 502);
  const form = new FormData();
  for (const parameter of target.parameters) form.append(parameter.name, parameter.value);
  form.append('file', new Blob([new Uint8Array(image.buffer)], { type: image.mimeType }), filename);
  const response = await fetch(target.url, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  await response.body?.cancel();
  if (!response.ok) throw shopifyFail('The image upload failed. Retry the same image.', 502);
  const created = await admin<{ fileCreate: { files: Media[]; userErrors: unknown[] } }>(
    `mutation ShopifyCreateImage($files:[FileCreateInput!]!){fileCreate(files:$files){files{${selection}} userErrors{field message}}}`,
    { files: [{ filename, originalSource: target.resourceUrl, contentType: 'IMAGE', alt, duplicateResolutionMode: 'RAISE_ERROR' }] });
  // A deterministic filename and RAISE_ERROR make retries and concurrent requests converge on the same file.
  const file = created.fileCreate.files[0] ?? await findFile(admin, filename);
  if (!file) throw shopifyFail('Shopify has not confirmed the uploaded image. Retry the same input to check it.', 422);
  return file;
}

export async function addShopifyProductImages(project: IProjectMetadata, domain: string, admin: Admin, input: z.infer<typeof shopifyImagesInput>) {
  const target = await admin<{ product: { id: string; title: string } | null }>(
    'query ShopifyImageProduct($id:ID!){product(id:$id){id title}}', { id: input.productId });
  if (!target.product) throw shopifyFail('Shopify could not find this product.', 404);
  const results: { index: number; success: boolean; mediaId?: string; url?: string; alt?: string; error?: string }[] = [];
  for (const [index, source] of input.images.entries()) {
    let file: Media | undefined;
    try {
      const image = await imageBytes(project, source);
      const digest = createHash('sha256').update(String(project._id)).update(domain).update(input.productId)
        .update(image.buffer).update(source.alt ?? '').digest('hex');
      const filename = `bump-${digest}.${image.extension}`;
      file = await findFile(admin, filename) ?? await uploadFile(admin, filename, image, source.alt);
      for (let attempt = 0; file.fileStatus !== 'READY' && file.fileStatus !== 'FAILED' && attempt < 4; attempt++) {
        await delay(750);
        const data: { node: Media | null } = await admin(`query ShopifyImageStatus($id:ID!){node(id:$id){... on MediaImage{${selection}}}}`, { id: file.id });
        if (!data.node) throw shopifyFail('Shopify could not find the uploaded image. Retry the same input.', 422);
        file = data.node;
      }
      if (file.fileStatus !== 'READY') throw shopifyFail(file.fileStatus === 'FAILED'
        ? 'Shopify could not process this image. Choose another image.'
        : 'Shopify is still processing this image. Retry the same input to finish adding it.', 422);
      const associated = await admin<{ fileUpdate: { files: Media[]; userErrors: unknown[] } }>(
        `mutation ShopifyAttachImage($files:[FileUpdateInput!]!){fileUpdate(files:$files){files{${selection}} userErrors{field message}}}`,
        { files: [{ id: file.id, referencesToAdd: [input.productId] }] });
      if (associated.fileUpdate.userErrors.length || !associated.fileUpdate.files.length)
        throw shopifyFail('Shopify could not attach the image. Check product and file permissions, then retry.', 422);
      const verified = await admin<{ product: { media: { nodes: { id: string; alt?: string | null; image?: Media['image'] }[] } } | null }>(
        'query ShopifyAttachedImage($id:ID!,$query:String!){product(id:$id){media(first:2,query:$query){nodes{id ... on MediaImage{alt image{url altText}}}}}}',
        { id: input.productId, query: `id:${file.id.split('/').pop()}` });
      const mediaId = file.id;
      const saved = verified.product?.media.nodes.find(row => row.id === mediaId);
      if (!saved) throw shopifyFail('Shopify has not confirmed the product image association. Retry the same input.', 422);
      results.push({ index, success: true, mediaId, url: saved.image?.url ?? file.image?.url,
        alt: saved.alt || saved.image?.altText });
    } catch (error) {
      const status = error instanceof AppDatabaseError ? error.statusCode : undefined;
      results.push({ index, success: false, ...(file ? { mediaId: file.id } : {}), error: error instanceof AppDatabaseError || error instanceof RemoteImageImportError ? error.message
        : 'The image could not be read or uploaded. Check that it belongs to this project and is a supported image, then retry.' });
      return { success: false, productId: input.productId, title: target.product.title, results, error: results.at(-1)!.error, failedIndex: index,
        reconnect: status === 401,
        ...(status === 403 ? { status: 'blocked', code: 'SHOPIFY_PERMISSION_DENIED', instructions: 'Stop and ask the owner to restore Shopify product and file permissions. Keep completed images. Do not bypass the denial.' } : {}) };
    }
  }
  return { success: true, productId: input.productId, title: target.product.title, results };
}
