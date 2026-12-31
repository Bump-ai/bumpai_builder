import mongoose, { Schema, Document } from 'mongoose';

export type GeneratedAssetStatus = 'queued' | 'generating' | 'ready' | 'failed' | 'superseded';
export type GeneratedAssetOrigin = 'plan' | 'build';

export interface IGeneratedAsset extends Document {
  projectId: mongoose.Types.ObjectId;
  userId: string;
  origin: GeneratedAssetOrigin;
  requestId?: string;
  batchId: string;
  planRevision: number;
  assetKey: string;
  title: string;
  prompt: string;
  purpose: string;
  route?: string;
  altText?: string;
  aspectRatio?: string;
  status: GeneratedAssetStatus;
  storagePath?: string;
  publicPath?: string;
  replacesPath?: string;
  sourcePath?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  sha256?: string;
  generationModel: string;
  providerUsage?: { at: Date; imageReturned: boolean; inputTokens?: number; outputTokens?: number; imageTokens?: number; textTokens?: number; thinkingTokens?: number; providerTotalTokens?: number; estimatedUsd: number; estimatedOutput: boolean };
  sequence: number;
  total: number;
  error?: string;
  usedInBuild: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const GeneratedAssetSchema = new Schema<IGeneratedAsset>({
  providerUsage: { type: new Schema({
    at: Date, imageReturned: Boolean, inputTokens: Number, outputTokens: Number, imageTokens: Number, textTokens: Number, thinkingTokens: Number, providerTotalTokens: Number, estimatedUsd: Number, estimatedOutput: Boolean,
  }, { _id: false }), default: undefined },
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true, index: true },
  userId: { type: String, required: true, index: true },
  origin: { type: String, enum: ['plan', 'build'], default: 'plan', index: true },
  requestId: { type: String, index: true },
  batchId: { type: String, required: true, index: true },
  planRevision: { type: Number, required: true, min: 0 },
  assetKey: { type: String, required: true },
  title: { type: String, required: true },
  prompt: { type: String, required: true },
  purpose: { type: String, required: true },
  route: { type: String },
  altText: { type: String },
  aspectRatio: { type: String },
  status: { type: String, enum: ['queued', 'generating', 'ready', 'failed', 'superseded'], default: 'queued', index: true },
  storagePath: { type: String },
  publicPath: { type: String },
  replacesPath: { type: String },
  sourcePath: { type: String },
  mimeType: { type: String },
  width: { type: Number },
  height: { type: Number },
  sha256: { type: String },
  generationModel: { type: String, required: true },
  sequence: { type: Number, required: true, min: 0 },
  total: { type: Number, required: true, min: 1, max: 8 },
  error: { type: String },
  usedInBuild: { type: Boolean, default: false },
}, { timestamps: true });

GeneratedAssetSchema.index({ projectId: 1, batchId: 1, sequence: 1 }, { unique: true });
GeneratedAssetSchema.index({ projectId: 1, planRevision: 1, assetKey: 1 });
GeneratedAssetSchema.index({ projectId: 1, origin: 1, createdAt: -1 });
GeneratedAssetSchema.index({ createdAt: 1 });
GeneratedAssetSchema.index({ 'providerUsage.at': 1 }, { sparse: true });

const GeneratedAsset = mongoose.models.GeneratedAsset || mongoose.model<IGeneratedAsset>('GeneratedAsset', GeneratedAssetSchema);
export default GeneratedAsset;
