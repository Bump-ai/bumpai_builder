import mongoose, { Schema, type Document, type Model } from 'mongoose';
import { FREE_DAILY_CREDITS, type BillingPlanId } from '../billing/catalog.js';

export interface PendingPlanChange {
  planId: BillingPlanId;
  creditAllowance: number;
  stripePriceId?: string;
  effectiveAt: Date;
  stripeInvoiceId?: string;
  kind: 'activation' | 'upgrade' | 'downgrade' | 'cancellation';
}

export interface IWorkspaceSubscription extends Document {
  workspaceId: mongoose.Types.ObjectId;
  planId: BillingPlanId;
  creditAllowance: number;
  status: 'free' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete';
  periodStart?: Date;
  periodEnd?: Date;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  stripePriceId?: string;
  pendingChange?: PendingPlanChange;
  createdAt: Date;
  updatedAt: Date;
}

const PendingPlanChangeSchema = new Schema<PendingPlanChange>({
  planId: { type: String, enum: ['free', 'solo', 'team'], required: true },
  creditAllowance: { type: Number, required: true, min: 0 },
  stripePriceId: String,
  effectiveAt: { type: Date, required: true },
  stripeInvoiceId: String,
  kind: { type: String, enum: ['activation', 'upgrade', 'downgrade', 'cancellation'], required: true },
}, { _id: false });

const WorkspaceSubscriptionSchema = new Schema<IWorkspaceSubscription>({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, unique: true, index: true },
  planId: { type: String, enum: ['free', 'solo', 'team'], default: 'free' },
  creditAllowance: { type: Number, default: FREE_DAILY_CREDITS, min: 0 },
  status: { type: String, enum: ['free', 'trialing', 'active', 'past_due', 'canceled', 'incomplete'], default: 'free' },
  periodStart: Date,
  periodEnd: Date,
  stripeCustomerId: { type: String, index: true, sparse: true },
  stripeSubscriptionId: { type: String, index: true, sparse: true },
  stripePriceId: String,
  pendingChange: PendingPlanChangeSchema,
}, { timestamps: true });

const WorkspaceSubscription: Model<IWorkspaceSubscription> =
  (mongoose.models.WorkspaceSubscription as Model<IWorkspaceSubscription> | undefined) ||
  mongoose.model<IWorkspaceSubscription>('WorkspaceSubscription', WorkspaceSubscriptionSchema);

export default WorkspaceSubscription;
