import mongoose from 'mongoose';
import { z } from 'zod';
import { shopifyDomain } from '../../../src/lib/builder/shopify.js';
import { ShopifyMerchantApp } from '../../models/ProjectShopify.mongoose.js';
import { AppDatabaseError } from '../app-database/config.js';
import { credentialAad, EnvelopeEncryptionService } from '../credentials/EnvelopeEncryptionService.js';
import { isLocalMode } from '../../local/config.js';

const inputSchema = z.strictObject({
  domain: z.string().trim().toLowerCase().regex(shopifyDomain),
  clientId: z.string().trim().regex(/^[a-zA-Z0-9_-]{8,128}$/),
  clientSecret: z.string().trim().regex(/^[a-zA-Z0-9_-]{12,256}$/),
});

export function shopifyMerchantAppsEnabled() {
  return process.env.SHOPIFY_MERCHANT_APPS === 'true' && process.env.SHOPIFY_PUBLIC_APP !== 'true';
}

const credentialId = (workspaceId: string, domain: string) => workspaceId + ':' + domain;
const aad = (workspaceId: string, domain: string, clientId: string) => credentialAad({
  environment: process.env.BUMPAI_ENVIRONMENT || (isLocalMode() ? 'local' : 'default'),
  provider: 'shopify-merchant-app', userId: workspaceId, credentialId: domain + ':' + clientId,
});

export async function listShopifyMerchantApps(workspaceId: string) {
  const apps = await ShopifyMerchantApp.find({ workspaceId }).select('domain clientId updatedAt').sort({ domain: 1 }).lean();
  return apps.map(({ domain, clientId, updatedAt }) => ({ domain, clientId, updatedAt }));
}

export async function saveShopifyMerchantApp(workspaceId: string, input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new AppDatabaseError('Enter the permanent myshopify.com address, Client ID, and Client secret from Shopify.', 'SHOPIFY_CONNECTOR', 422);
  const { domain, clientId, clientSecret } = parsed.data;
  const _id = credentialId(workspaceId, domain);
  const credential = await new EnvelopeEncryptionService().encrypt(clientSecret, aad(workspaceId, domain, clientId));
  try {
    await ShopifyMerchantApp.updateOne({ _id, workspaceId }, { $set: { clientId, credential }, $setOnInsert: { domain } }, { upsert: true });
  } catch (error) {
    if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000)
      throw new AppDatabaseError('A Shopify app was just saved for this store. Refresh and try again.', 'SHOPIFY_CONNECTOR', 409);
    throw error;
  }
  return { domain, clientId };
}

export async function shopifyMerchantApp(workspaceId: string, domain: string) {
  const app = await ShopifyMerchantApp.findOne({ _id: credentialId(workspaceId, domain), workspaceId }).select('+credential').lean();
  if (!app) return;
  return { clientId: app.clientId, clientSecret: await new EnvelopeEncryptionService().decrypt(app.credential, aad(workspaceId, domain, app.clientId)) };
}
