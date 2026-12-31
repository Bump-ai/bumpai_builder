import mongoose from 'mongoose';
import type { WrappedDataKey } from '../services/credentials/EnvelopeEncryptionService.js';

const credential = new mongoose.Schema<WrappedDataKey>({
  ciphertext: String, iv: String, authTag: String, wrappedDek: String, kmsKeyName: String,
}, { _id: false });
const project = new mongoose.Schema({
  projectId: { type: String, required: true, unique: true }, domain: { type: String, required: true },
  name: { type: String, required: true }, storefrontToken: { type: String, select: false },
  lifecycle: { type: String, enum: ['preview', 'merchant'], default: 'merchant' },
  clientId: String, authorizedAt: Date,
}, { timestamps: true });
const grant = new mongoose.Schema({
  projectId: { type: String, required: true }, userId: { type: String, required: true },
  domain: { type: String, required: true }, credential: { type: credential, required: true, select: false },
  clientId: String, authorizedAt: Date,
  expiresAt: { type: Date, required: true, expires: 0 },
});
grant.index({ projectId: 1, userId: 1, domain: 1 }, { unique: true });
const authorization = new mongoose.Schema({
  stateHash: { type: String, required: true, unique: true }, projectId: { type: String, required: true },
  userId: { type: String, required: true }, requestId: { type: String, required: true },
  domain: { type: String, required: true }, expiresAt: { type: Date, required: true, expires: 0 },
  clientId: String, workspaceId: String,
  phase: { type: String, enum: ['bootstrap', 'user'], default: 'user' },
  bootstrapCredential: { type: credential, select: false },
});
export const ProjectShopify = mongoose.model('ProjectShopify', project);
export const ProjectShopifyGrant = mongoose.model('ProjectShopifyGrant', grant);
export const ShopifyAuthorization = mongoose.model('ShopifyAuthorization', authorization);
export const ShopifyMerchantApp = mongoose.model('ShopifyMerchantApp', new mongoose.Schema({
  _id: { type: String, required: true },
  workspaceId: { type: String, required: true, index: true },
  domain: { type: String, required: true },
  clientId: { type: String, required: true },
  credential: { type: credential, required: true, select: false },
}, { timestamps: true }));

// One short-lived browser-bound handoff from a project to Shopify's hosted installer.
export const ShopifyStoreSelection = mongoose.model('ShopifyStoreSelection', new mongoose.Schema({
  stateHash: { type: String, required: true, unique: true },
  projectId: { type: String, required: true }, userId: { type: String, required: true },
  requestId: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}));

const preview = new mongoose.Schema({
  projectId: { type: String, required: true, unique: true },
  status: { type: String, enum: ['creating', 'ready', 'unconfirmed'], required: true },
  shopId: String, domain: String, name: String, profileKey: String,
}, { timestamps: true });
export const ProjectShopifyPreview = mongoose.model('ProjectShopifyPreview', preview);
