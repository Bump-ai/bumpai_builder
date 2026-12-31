import mongoose, { Schema, type Document, type Model } from 'mongoose';

export type CreditTransactionType = 'grant' | 'reserve' | 'consume' | 'release' | 'expire' | 'refund' | 'adjustment';

export interface ICreditTransaction extends Document {
  workspaceId: mongoose.Types.ObjectId;
  memberId?: string;
  projectId?: mongoose.Types.ObjectId;
  grantId?: mongoose.Types.ObjectId;
  type: CreditTransactionType;
  amount: number;
  idempotencyKey: string;
  providerMode?: 'platform' | 'byok';
  modelName?: string;
  requestId?: string;
  stripeEventId?: string;
  estimatedCostUsd?: number;
  builderRuntimeUsed?: number;
  createdAt: Date;
  metadata?: Record<string, unknown>;
}

const CreditTransactionSchema = new Schema<ICreditTransaction>({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  memberId: { type: String, index: true },
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', index: true },
  grantId: { type: Schema.Types.ObjectId, ref: 'CreditGrant' },
  type: { type: String, enum: ['grant', 'reserve', 'consume', 'release', 'expire', 'refund', 'adjustment'], required: true, index: true },
  amount: { type: Number, required: true },
  idempotencyKey: { type: String, required: true, unique: true },
  providerMode: { type: String, enum: ['platform', 'byok'] },
  modelName: String,
  requestId: { type: String, index: true },
  stripeEventId: { type: String, index: true },
  estimatedCostUsd: Number,
  builderRuntimeUsed: Number,
  createdAt: { type: Date, default: Date.now, index: true },
  metadata: { type: Schema.Types.Mixed },
}, { versionKey: false });

CreditTransactionSchema.index({ workspaceId: 1, createdAt: -1 });

const CreditTransaction: Model<ICreditTransaction> =
  (mongoose.models.CreditTransaction as Model<ICreditTransaction> | undefined) ||
  mongoose.model<ICreditTransaction>('CreditTransaction', CreditTransactionSchema);

export default CreditTransaction;
