import mongoose, { Schema } from "mongoose";
const operation = new Schema(
  {
    projectId: { type: String, required: true },
    quotaSlot: Number,
    nextAttemptAt: Date,
    deferredCount: { type: Number, default: 0 },
    environment: { type: String, required: true },
    id: { type: String, required: true, unique: true },
    kind: {
      type: String,
      enum: ["backup", "restore", "export", "portability", "csv"],
      required: true,
    },
    actor: { type: String, required: true, select: false },
    requestHash: { type: String, required: true, select: false },
    input: { type: Schema.Types.Mixed, select: false },
    status: {
      type: String,
      enum: ["queued", "running", "succeeded", "failed", "interrupted"],
      required: true,
    },
    phase: String,
    result: Schema.Types.Mixed,
    errorCode: String,
    leaseOwner: String,
    leaseUntil: Date,
    object: { type: String, select: false },
    generation: { type: String, select: false },
    checksum: { type: String, select: false },
    sizeBytes: Number,
    downloadExpiresAt: Date,
    historyExpiresAt: Date,
    artifactsCleanedAt: Date,
  },
  { timestamps: true },
);
operation.index({ environment: 1, status: 1, createdAt: 1 });
operation.index({ projectId: 1, createdAt: -1 });
operation.index({ environment: 1, downloadExpiresAt: 1 });
operation.index({ environment: 1, status: 1, artifactsCleanedAt: 1 });
operation.index({ historyExpiresAt: 1 }, { expireAfterSeconds: 0 });
operation.index(
  { projectId: 1, quotaSlot: 1 },
  { unique: true, partialFilterExpression: { quotaSlot: { $type: "number" } } },
);
export const AppBackendOperation =
  mongoose.models.AppBackendOperation ||
  mongoose.model("AppBackendOperation", operation);
