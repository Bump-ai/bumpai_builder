import mongoose, { Schema, type Document, type Model } from 'mongoose';

export type CreditSource = 'daily' | 'monthly' | 'addon' | 'topup' | 'bonus' | 'promotion' | 'refund' | 'upgrade_delta';

export interface ICreditGrant extends Document {
  workspaceId: mongoose.Types.ObjectId;
  source: CreditSource;
  amount: number;
  remaining: number;
  priority: number;
  grantedAt: Date;
  expiresAt?: Date;
  grantKey: string;
  metadata?: Record<string, unknown>;
}

const CreditGrantSchema = new Schema<ICreditGrant>({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  source: { type: String, enum: ['daily', 'monthly', 'addon', 'topup', 'bonus', 'promotion', 'refund', 'upgrade_delta'], required: true },
  amount: { type: Number, required: true, min: 0 },
  remaining: { type: Number, required: true, min: 0 },
  priority: { type: Number, required: true, index: true },
  grantedAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, index: true },
  grantKey: { type: String, required: true, unique: true },
  metadata: { type: Schema.Types.Mixed },
}, { versionKey: false });

CreditGrantSchema.index({ workspaceId: 1, remaining: 1, expiresAt: 1, priority: 1 });

const CreditGrant: Model<ICreditGrant> =
  (mongoose.models.CreditGrant as Model<ICreditGrant> | undefined) ||
  mongoose.model<ICreditGrant>('CreditGrant', CreditGrantSchema);

export default CreditGrant;
