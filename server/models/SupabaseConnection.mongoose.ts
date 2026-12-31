import mongoose, { Schema } from 'mongoose';

const encrypted = {
  ciphertext: { type: String, required: true, select: false },
  iv: { type: String, required: true, select: false },
  authTag: { type: String, required: true, select: false },
  wrappedDek: { type: String, required: true, select: false },
  kmsKeyName: { type: String, required: true, select: false },
};

const connectionSchema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, required: true, unique: true },
  connectedBy: { type: String, required: true },
  ...encrypted,
  expiresAt: { type: Date, required: true },
  refreshLockId: String,
  refreshLockUntil: Date,
  status: { type: String, enum: ['connected', 'reauthorize'], default: 'connected' },
}, { timestamps: true });

const requestSchema = new Schema({
  stateHash: { type: String, required: true, unique: true },
  userId: { type: String, required: true },
  workspaceId: { type: Schema.Types.ObjectId, required: true },
  projectId: { type: Schema.Types.ObjectId },
  redirectUri: { type: String, required: true },
  ...encrypted,
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

// New OAuth grants are isolated by organization. Keep the legacy workspace
// collection readable so existing project bindings still resolve their grant.
const organizationGrantSchema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, required: true },
  organizationId: { type: String, required: true },
  organizationName: { type: String, required: true },
  connectedBy: { type: String, required: true },
  ...encrypted,
  expiresAt: { type: Date, required: true },
  refreshLockId: String,
  refreshLockUntil: Date,
  status: { type: String, enum: ['connected', 'reauthorize'], required: true },
}, { timestamps: true });
organizationGrantSchema.index({ workspaceId: 1, organizationId: 1 }, { unique: true });

export const SupabaseConnection = mongoose.models.SupabaseConnection || mongoose.model('SupabaseConnection', connectionSchema);
export const SupabaseOrganizationGrant = mongoose.models.SupabaseOrganizationGrant || mongoose.model('SupabaseOrganizationGrant', organizationGrantSchema);
export const SupabaseOAuthRequest = mongoose.models.SupabaseOAuthRequest || mongoose.model('SupabaseOAuthRequest', requestSchema);
export const ENCRYPTED_FIELDS = '+ciphertext +iv +authTag +wrappedDek +kmsKeyName';
