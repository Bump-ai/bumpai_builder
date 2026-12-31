import mongoose, { Schema, type Document, type Model } from 'mongoose';

export interface ICreditReservation extends Document {
  workspaceId: mongoose.Types.ObjectId;
  memberId: string;
  projectId: mongoose.Types.ObjectId;
  requestId: string;
  amount: number;
  status: 'active' | 'settling' | 'settled' | 'released';
  expiresAt: Date;
  requestedCredits?: number;
  revenueUsdPerCredit?: number;
  estimatedModelUsd?: number;
  estimatedComputeUsd?: number;
  actualCredits?: number;
  createdAt: Date;
  updatedAt: Date;
}

const CreditReservationSchema = new Schema<ICreditReservation>({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  memberId: { type: String, required: true },
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true },
  requestId: { type: String, required: true, unique: true },
  amount: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ['active', 'settling', 'settled', 'released'], default: 'active' },
  expiresAt: { type: Date, required: true, index: true },
  requestedCredits: Number,
  revenueUsdPerCredit: Number,
  estimatedModelUsd: Number,
  estimatedComputeUsd: Number,
  actualCredits: Number,
}, { timestamps: true });

// Keep bounded historical artifact lookups on the project's reservation range.
CreditReservationSchema.index({ projectId: 1, memberId: 1 });

const CreditReservation: Model<ICreditReservation> =
  (mongoose.models.CreditReservation as Model<ICreditReservation> | undefined) ||
  mongoose.model<ICreditReservation>('CreditReservation', CreditReservationSchema);

export default CreditReservation;
