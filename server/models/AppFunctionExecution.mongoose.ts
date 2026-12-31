import mongoose, { Schema } from "mongoose";
const execution = new Schema(
  {
    id: { type: String, required: true, unique: true },
    projectId: { type: String, required: true },
    name: { type: String, required: true },
    version: { type: String, required: true },
    environment: { type: String, required: true },
    status: {
      type: String,
      enum: ["queued", "provisioning", "running", "succeeded", "failed"],
      required: true,
    },
    input: { type: Schema.Types.Mixed, select: false },
    context: { type: Schema.Types.Mixed, select: false },
    secretHash: { type: String, select: false },
    deadlineAt: { type: Date, required: true },
    claimOwner: String,
    claimUntil: Date,
    result: { type: Schema.Types.Mixed, select: false },
    logs: [{ _id: false, at: String, message: String }],
    errorCode: String,
    durationMs: Number,
    rpcIds: { type: [String], default: [], select: false },
    rpcResults: { type: Schema.Types.Mixed, select: false },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true, minimize: false },
);
execution.index({ environment: 1, status: 1, createdAt: 1 });
export const AppFunctionExecution =
  mongoose.models.AppFunctionExecution ||
  mongoose.model("AppFunctionExecution", execution);
