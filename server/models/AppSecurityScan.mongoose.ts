import mongoose, { Schema } from "mongoose";
import { DEFAULT_MODEL_ID } from "../../src/lib/builder/platform-models.js";
const scan = new Schema(
  {
    id: { type: String, required: true, unique: true },
    projectId: { type: Schema.Types.ObjectId, required: true, index: true },
    environment: { type: String, required: true },
    actor: { type: String, required: true, select: false },
    modelId: { type: String, required: true, default: DEFAULT_MODEL_ID },
    modelName: String,
    provider: { type: String, required: true, default: "gemini" },
    credentialId: { type: String, select: false },
    requestHash: { type: String, required: true, select: false },
    status: {
      type: String,
      required: true,
      enum: ["queued", "running", "completed", "failed", "interrupted"],
    },
    phase: { type: String, required: true },
    version: { type: Schema.Types.Mixed, required: true },
    includeUi: { type: Boolean, default: true },
    active: { type: Boolean, default: true },
    workerSlot: { type: Number },
    leaseOwner: { type: String, select: false },
    leaseUntil: { type: Date, select: false },
    eligibleAt: { type: Date },
    result: { type: Schema.Types.Mixed },
    error: String,
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);
scan.index(
  { projectId: 1, active: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
scan.index(
  { environment: 1, workerSlot: 1 },
  { unique: true, partialFilterExpression: { status: "running" } },
);
export const AppSecurityScanModel =
  mongoose.models.AppSecurityScan || mongoose.model("AppSecurityScan", scan);
