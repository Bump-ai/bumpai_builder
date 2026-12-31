import mongoose, { Schema } from "mongoose";
const job = new Schema(
  {
    projectId: { type: String, required: true },
    id: { type: String, required: true, unique: true },
    slot: { type: Number, required: true },
    name: { type: String, required: true },
    functionName: { type: String, required: true },
    backendEpoch: Number,
    schedule: { type: String, required: true },
    timeZone: { type: String, required: true },
    input: { type: Schema.Types.Mixed, select: false },
    enabled: { type: Boolean, default: true },
    revision: { type: Number, required: true },
    maxAttempts: { type: Number, default: 3 },
    nextRunAt: { type: Date, required: true },
    lastRunAt: Date,
    dispatchOwner: String,
    dispatchUntil: Date,
    runningOccurrence: String,
    runningUntil: Date,
  },
  { timestamps: true, minimize: false },
);
job.add({ environment: { type: String, required: true } });
job.index({ projectId: 1, name: 1 }, { unique: true });
job.index({ projectId: 1, slot: 1 }, { unique: true });
job.index({ environment: 1, enabled: 1, nextRunAt: 1 });
const occurrence = new Schema(
  {
    projectId: { type: String, required: true },
    id: { type: String, required: true, unique: true },
    jobId: { type: String, required: true },
    jobRevision: { type: Number, required: true },
    functionName: { type: String, required: true },
    version: { type: String, required: true },
    scheduledAt: { type: Date, required: true },
    input: { type: Schema.Types.Mixed, select: false },
    manual: { type: Boolean, default: false },
    status: {
      type: String,
      enum: [
        "queued",
        "running",
        "retry_wait",
        "succeeded",
        "failed",
        "skipped",
      ],
      required: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, required: true },
    nextAttemptAt: { type: Date, required: true },
    leaseOwner: String,
    leaseUntil: Date,
    invocationId: String,
    errorCode: String,
    durationMs: Number,
    expiresAt: { type: Date, expires: 0, required: true },
  },
  { timestamps: true, minimize: false },
);
occurrence.add({
  environment: { type: String, required: true },
  authEpoch: { type: Number, required: true, default: 1 },
});
occurrence.index(
  { jobId: 1, scheduledAt: 1 },
  { unique: true, partialFilterExpression: { manual: false } },
);
occurrence.index({ environment: 1, status: 1, nextAttemptAt: 1 });
occurrence.index({ projectId: 1, jobId: 1, createdAt: -1 });
export const AppJob = mongoose.models.AppJob || mongoose.model("AppJob", job);
export const AppJobOccurrence =
  mongoose.models.AppJobOccurrence ||
  mongoose.model("AppJobOccurrence", occurrence);
export const initializeJobModels = () =>
  Promise.all([AppJob, AppJobOccurrence].map((model) => model.init()));
