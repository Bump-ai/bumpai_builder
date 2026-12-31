import mongoose from 'mongoose';
import type { WrappedDataKey } from '../services/credentials/EnvelopeEncryptionService.js';

const encrypted = new mongoose.Schema<WrappedDataKey>({ ciphertext: String, iv: String, authTag: String, wrappedDek: String, kmsKeyName: String }, { _id: false });
// Browser-bound, single-use authorization. Never a permanent offline merchant session.
export const ShopifyPublicHandoff = mongoose.model('ShopifyPublicHandoff', new mongoose.Schema({
  stateHash: { type: String, required: true, unique: true }, browserHash: { type: String, required: true },
  clientId: { type: String, required: true }, domain: { type: String, required: true },
  phase: { type: String, enum: ['bootstrap', 'user', 'ready', 'connecting', 'consumed'], required: true },
  offline: { type: encrypted, select: false }, online: { type: encrypted, select: false },
  onlineExpiresAt: Date, name: String, userId: String, projectId: String, requestId: String,
  authorizedAt: Date, expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true }));

// Keeps revocation ordering independent of project links and delayed deliveries.
const installation = new mongoose.Schema({
  clientId: { type: String, required: true }, domain: { type: String, required: true },
  revokedAt: Date,
}, { timestamps: true });
installation.index({ clientId: 1, domain: 1 }, { unique: true });
export const ShopifyInstallation = mongoose.model('ShopifyInstallation', installation);

const delivery = new mongoose.Schema({
  clientId: { type: String, required: true }, deliveryId: { type: String, required: true },
  domain: { type: String, required: true }, topic: { type: String, required: true },
  payload: { type: encrypted, select: false }, bodyHash: { type: String, required: true },
  triggeredAt: Date, dueAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'review', 'completed'], default: 'pending' },
  projectIds: [String], completedAt: Date, receipt: { type: encrypted, select: false },
}, { timestamps: true });
delivery.index({ clientId: 1, deliveryId: 1 }, { unique: true });
delivery.index({ status: 1, dueAt: 1 });
// No TTL: an unresolved privacy request must not silently expire.
export const ShopifyWebhookDelivery = mongoose.model('ShopifyWebhookDelivery', delivery);
