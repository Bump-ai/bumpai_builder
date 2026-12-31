import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { BillingPlanId } from '../billing/catalog.js';

export type BillingHistoryStatus = 'paid' | 'open' | 'failed' | 'void' | 'refunded';

export interface IWorkspaceBillingHistory extends Document {
  workspaceId: mongoose.Types.ObjectId;
  stripeInvoiceId?: string;
  stripeSubscriptionId?: string;
  planId: BillingPlanId;
  creditAllowance: number;
  creditsGranted?: number | null;
  amountPaidMinor: number;
  billingReason?: string;
  subscriberId?: string;
  currency: string;
  status: BillingHistoryStatus;
  purchasedAt: Date;
  periodStart?: Date;
  periodEnd?: Date;
  invoiceUrl?: string;
  createdAt: Date;
  updatedAt: Date;
}

const WorkspaceBillingHistorySchema = new Schema<IWorkspaceBillingHistory>({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  stripeInvoiceId: { type: String, unique: true, sparse: true, index: true },
  stripeSubscriptionId: { type: String, index: true, sparse: true },
  planId: { type: String, enum: ['free', 'solo', 'team'], required: true },
  creditAllowance: { type: Number, required: true, min: 0 },
  creditsGranted: { type: Number, default: null },
  amountPaidMinor: { type: Number, required: true, min: 0 },
  billingReason: String,
  subscriberId: String,
  currency: { type: String, required: true, default: 'usd' },
  status: { type: String, enum: ['paid', 'open', 'failed', 'void', 'refunded'], required: true },
  purchasedAt: { type: Date, required: true, index: true },
  periodStart: Date,
  periodEnd: Date,
  invoiceUrl: String,
}, { timestamps: true, versionKey: false });

WorkspaceBillingHistorySchema.index({ workspaceId: 1, purchasedAt: -1 });

const WorkspaceBillingHistory: Model<IWorkspaceBillingHistory> =
  (mongoose.models.WorkspaceBillingHistory as Model<IWorkspaceBillingHistory> | undefined) ||
  mongoose.model<IWorkspaceBillingHistory>('WorkspaceBillingHistory', WorkspaceBillingHistorySchema);

export default WorkspaceBillingHistory;
