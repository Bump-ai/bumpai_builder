import mongoose, { Schema } from 'mongoose';

const operation = new Schema({
  digest: { type: String, required: true },
  rows: { type: Number, required: true },
  bytes: { type: Number, required: true },
  complete: { type: Boolean, default: false },
  inserted: Number,
  skipped: Number,
}, { _id: false });

const schema = new Schema({
  requestId: { type: String, required: true, unique: true },
  projectId: { type: Schema.Types.ObjectId, required: true },
  aiProjectId: { type: Schema.Types.ObjectId, required: true },
  workspaceId: { type: Schema.Types.ObjectId, required: true },
  userId: { type: String, required: true },
  bindingId: { type: Schema.Types.ObjectId, required: true },
  bindingFingerprint: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  closedAt: Date,
  usedRows: { type: Number, default: 0 },
  usedBytes: { type: Number, default: 0 },
  operations: { type: [operation], default: [] },
}, { timestamps: true });

export const SupabaseExampleImportGrant = mongoose.models.SupabaseExampleImportGrant || mongoose.model('SupabaseExampleImportGrant', schema);
