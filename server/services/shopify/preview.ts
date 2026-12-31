import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { z } from 'zod';
import mongoose from 'mongoose';
import { isLocalMode } from '../../local/config.js';
import type { IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import { ConnectorLinkRequestModel } from '../../models/ConnectorLinkRequest.mongoose.js';
import { ProjectShopify, ProjectShopifyPreview } from '../../models/ProjectShopify.mongoose.js';
import { shopifyDomain } from '../../../src/lib/builder/shopify.js';
import { requireAuthorizationPermission, shopifyFail, shopifyVersion } from './connection.js';
import type { ShopifyClaimStatus } from '../../../src/lib/builder/shopify.js';

const execute = promisify(execFile);
const configured = () => isLocalMode()
  && isAbsolute(process.env.BUMP_SHOPIFY_PREVIEW_CLI ?? '')
  && isAbsolute(process.env.BUMP_SHOPIFY_PREVIEW_STATE_DIR ?? '');

async function cli(args: string[], profileKey?: string | null): Promise<unknown> {
  if (!configured()) throw shopifyFail('Automatic preview store setup is unavailable in this environment.', 503);
  if (profileKey && !/^[a-f0-9]{24}$/.test(profileKey)) throw shopifyFail('Invalid Shopify preview profile.', 422);
  const root = profileKey ? join(process.env.BUMP_SHOPIFY_PREVIEW_STATE_DIR!, profileKey) : process.env.BUMP_SHOPIFY_PREVIEW_STATE_DIR!;
  const paths = {
    APPDATA: join(root, 'roaming'),
    LOCALAPPDATA: join(root, 'local'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_DATA_HOME: join(root, 'data'),
  };
  await Promise.all(Object.values(paths).map(path => mkdir(path, { recursive: true })));
  const systemKeys = /^(?:path|systemroot|windir|comspec|pathext|tmp|temp|https?_proxy|no_proxy|node_extra_ca_certs)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => systemKeys.test(key)));
  const { stdout } = await execute(process.execPath, [process.env.BUMP_SHOPIFY_PREVIEW_CLI!, ...args, '--json', '--no-input'],
    { timeout: 45_000, maxBuffer: 256_000, windowsHide: true, cwd: root,
      env: { ...env, ...paths, NODE_ENV: 'development', OPT_OUT_INSTRUMENTATION: 'true', SHOPIFY_CLI_NO_ANALYTICS: '1' } });
  return JSON.parse(stdout);
}

async function requireRequest(project: IProjectMetadata, userId: string, requestId: string) {
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  const projectId = String(project._id);
  if (!/^[a-f0-9]{24}$/.test(requestId) || !await ConnectorLinkRequestModel.exists({
    _id: requestId, projectId, userId, connector: 'shopify', setup: 'new', status: 'pending', expiresAt: { $gt: new Date() },
  })) throw shopifyFail('This Shopify setup request is unavailable.', 409);
  return projectId;
}

export async function readShopifyPreview(project: IProjectMetadata, userId: string, requestId: string) {
  const projectId = await requireRequest(project, userId, requestId);
  const row = await ProjectShopifyPreview.findOne({ projectId }).lean();
  return { available: configured(), store: row ? { status: row.status, domain: row.domain, name: row.name } : null };
}

export async function createShopifyPreview(project: IProjectMetadata, userId: string, requestId: string, input: unknown) {
  const projectId = await requireRequest(project, userId, requestId);
  if (!configured()) throw shopifyFail('Automatic preview store setup is unavailable in this environment.', 503);
  const { country } = z.strictObject({ country: z.string().regex(/^[A-Z]{2}$/) }).parse(input);
  if (await ProjectShopify.exists({ projectId })) throw shopifyFail('This project already has a Shopify store.', 409);
  await ProjectShopifyPreview.init();
  const row = await ProjectShopifyPreview.findOneAndUpdate({ projectId },
      { $setOnInsert: { status: 'creating', profileKey: projectId } }, { upsert: true, returnDocument: 'after', includeResultMetadata: true });
  if (row.lastErrorObject?.updatedExisting) return readShopifyPreview(project, userId, requestId);
  try {
    const { store } = z.object({ store: z.object({
      id: z.string().regex(/^\d+$/), subdomain: z.string().regex(shopifyDomain), name: z.string().min(1).max(120),
    }) }).parse(await cli(['store', 'create', 'preview', '--name=' + project.name.slice(0, 80), '--country', country], projectId));
    await ProjectShopifyPreview.updateOne({ projectId, status: 'creating' },
      { $set: { status: 'ready', shopId: store.id, domain: store.subdomain, name: store.name } });
  } catch {
    await ProjectShopifyPreview.updateOne({ projectId, status: 'creating' }, { $set: { status: 'unconfirmed' } });
    throw shopifyFail('Shopify did not confirm store creation. Check Shopify before creating another store.', 502);
  }
  return readShopifyPreview(project, userId, requestId);
}

export async function getShopifyClaimUrl(project: IProjectMetadata, userId: string, requestId?: string) {
  const projectId = requestId ? await requireRequest(project, userId, requestId) : String(project._id);
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  if (!requestId && !await ProjectShopify.exists({ projectId, lifecycle: 'preview' }))
    throw shopifyFail('This project has no unclaimed Shopify preview store.', 409);
  const row = await ProjectShopifyPreview.findOne({ projectId, status: 'ready' }).lean();
  if (!row?.domain || !shopifyDomain.test(row.domain)) throw shopifyFail('Create the Shopify preview store first.', 409);
  try {
    const info = z.object({ type: z.literal('preview'), subdomain: z.literal(row.domain), saveUrl: z.url() })
      .parse(await cli(['store', 'info', '--store', row.domain], row.profileKey));
    const url = new URL(info.saveUrl);
    if (url.origin !== 'https://admin.shopify.com' || url.username || url.password) throw new Error('Invalid claim URL');
    return { url: url.href };
  } catch {
    throw shopifyFail('Shopify could not provide a claim link. If you already claimed this store, continue to Connect to Bump.', 409);
  }
}

/** Never infer a successful claim from an invalid/expired CLI credential. Merchant OAuth is authoritative. */
export async function readShopifyClaimStatus(project: IProjectMetadata, userId: string, requestId?: string): Promise<ShopifyClaimStatus> {
  const projectId = String(project._id);
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  const store = await ProjectShopify.findOne({ projectId }).select('lifecycle domain').lean();
  if (store?.lifecycle === 'merchant') return { status: 'connected' };
  if (requestId) await requireRequest(project, userId, requestId);
  else if (store?.lifecycle !== 'preview') throw shopifyFail('This project has no Shopify preview store.', 409);
  const row = await ProjectShopifyPreview.findOne({ projectId, status: 'ready' }).lean();
  if (!row?.domain) throw shopifyFail('Create the Shopify preview store first.', 409);
  try {
    const info = z.object({ type: z.literal('preview'), subdomain: z.literal(row.domain) })
      .parse(await cli(['store', 'info', '--store', row.domain], row.profileKey));
    return { status: 'unclaimed', domain: info.subdomain };
  } catch {
    return { status: 'verification_failed', domain: row.domain };
  }
}

/** This is Shopify's own theme preview, not a Bump headless Storefront token. */
export async function getShopifyNativePreviewUrl(project: IProjectMetadata, userId: string, requestId?: string) {
  const projectId = requestId ? await requireRequest(project, userId, requestId) : String(project._id);
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  if (!requestId && !await ProjectShopify.exists({ projectId, lifecycle: 'preview' }))
    throw shopifyFail('This project has no unclaimed Shopify preview store.', 409);
  const row = await ProjectShopifyPreview.findOne({ projectId, status: 'ready' }).lean();
  if (!row?.domain || !row.shopId) throw shopifyFail('Create the Shopify preview store first.', 409);
  try {
    const info = z.object({ type: z.literal('preview'), subdomain: z.literal(row.domain), accessUrl: z.url() })
      .parse(await cli(['store', 'info', '--store', row.domain], row.profileKey));
    const url = new URL(info.accessUrl);
    if (url.origin !== 'https://app.shopify.com' || url.pathname !== '/auth/preview-store/' + row.shopId
      || url.username || url.password || url.hash) throw new Error('Unexpected Shopify preview URL');
    return { url: url.href };
  } catch {
    throw shopifyFail('Shopify could not open this preview. It may have been claimed or expired. Check the claim status or connect your Shopify account.', 409);
  }
}

/** A preview's local CLI profile is private to this project and never returned to the agent. */
export async function previewAdmin<T>(projectId: string, domain: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const preview = await ProjectShopifyPreview.findOne({ projectId, domain, status: 'ready' }).lean();
  if (!preview) throw shopifyFail('This Shopify preview store is unavailable.', 409);
  try {
    const response = await cli(['store', 'execute', '--store', domain, '--version', shopifyVersion,
      '--query', query, '--variables', JSON.stringify(variables), '--allow-mutations'], preview.profileKey) as { data?: T };
    if (!response?.data) throw new Error('Missing Shopify response');
    return response.data;
  } catch {
    // CLI stderr may contain credentials. Only expose guidance that is safe for chat and timeline.
    throw shopifyFail('Shopify preview access failed. The store may have expired, been claimed, or lack permission for this action. If claimed, connect your Shopify account. Successful catalog changes are kept.', 409);
  }
}

export async function connectShopifyPreview(project: IProjectMetadata, userId: string, requestId: string) {
  const projectId = await requireRequest(project, userId, requestId);
  const row = await ProjectShopifyPreview.findOne({ projectId, status: 'ready' }).lean();
  if (!row?.domain || !row.name) throw shopifyFail('Create a Shopify preview store first.', 409);
  const { domain, name } = row;
  // Validate live ownership before exposing any catalog operation. A claimed store needs merchant OAuth.
  const info = z.object({ type: z.literal('preview'), subdomain: z.literal(row.domain) })
    .safeParse(await cli(['store', 'info', '--store', row.domain], row.profileKey));
  if (!info.success) throw shopifyFail('This store is no longer an unclaimed preview. Connect your Shopify account.', 409);
  await ProjectShopify.init();
  await mongoose.connection.transaction(async session => {
    if (await ProjectShopify.exists({ projectId }).session(session)) throw shopifyFail('This project already has a Shopify connection.', 409);
    const linked = await ConnectorLinkRequestModel.updateOne({ _id: requestId, projectId, userId, status: 'pending', expiresAt: { $gt: new Date() } },
      { $set: { status: 'linked', shopifyDomain: row.domain } }, { session });
    if (!linked.modifiedCount) throw shopifyFail('This Shopify setup request is unavailable.', 409);
    await ProjectShopify.create([{ projectId, domain, name, lifecycle: 'preview' }], { session });
  });
  return { connected: true };
}
