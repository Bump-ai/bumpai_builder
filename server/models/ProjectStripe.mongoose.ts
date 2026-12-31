import mongoose from "mongoose";
import type { PaymentMode } from "../../src/lib/builder/stripe-payments.js";

type Encrypted = { ciphertext: string; iv: string; tag: string };
const encrypted = new mongoose.Schema<Encrypted>({ ciphertext: String, iv: String, tag: String }, { _id: false });
const config = new mongoose.Schema({
  projectId: { type: String, required: true },
  mode: { type: String, enum: ["test", "live"], required: true },
  accountId: { type: String, required: true },
  revision: { type: String, required: true },
  chargesEnabled: Boolean,
  key: { type: encrypted, required: true, select: false },
  webhookId: String,
  webhookUrl: String,
  webhookSecret: { type: encrypted, select: false },
  webhookReceivedAt: Date,
  liveEnabled: { type: Boolean, default: false },
}, { timestamps: true });
config.index({ projectId: 1, mode: 1 }, { unique: true });
export const ProjectStripe = mongoose.model("ProjectStripe", config);

export type StripeOrderStatus = "open" | "pending" | "paid" | "failed" | "expired" | "canceled";
export interface StripeOrderRecord {
  _id: string; projectId: string; mode: PaymentMode; accountId: string; priceId: string; product: string;
  proofHash: string; returnHash: string; sessionId?: string; status: StripeOrderStatus;
  amount: number; currency: string; tax?: number; paidAt?: Date; email?: string; paymentIntent?: string;
  subscription?: string; createdAt: Date; updatedAt: Date;
}
const order = new mongoose.Schema<StripeOrderRecord>({
  _id: String,
  projectId: { type: String, required: true }, mode: { type: String, enum: ["test", "live"], required: true },
  accountId: { type: String, required: true }, priceId: { type: String, required: true }, product: { type: String, required: true },
  proofHash: { type: String, required: true, select: false }, returnHash: { type: String, required: true, select: false },
  sessionId: String,
  status: { type: String, enum: ["open", "pending", "paid", "failed", "expired", "canceled"], default: "open" },
  amount: Number, currency: String, tax: Number, paidAt: Date, email: String, paymentIntent: String, subscription: String,
}, { timestamps: true });
order.index({ projectId: 1, mode: 1, accountId: 1, createdAt: -1 });
export const ProjectStripeOrder = mongoose.model("ProjectStripeOrder", order);
