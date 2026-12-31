import mongoose, { Schema } from "mongoose";
const schema = new Schema(
  {
    id: { type: String, required: true, unique: true },
    projectId: { type: Schema.Types.ObjectId, required: true, index: true },
    environment: { type: String, required: true },
    actor: { type: String, required: true, select: false },
    version: { type: Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ["running", "completed", "failed"],
      required: true,
    },
    slot: Number,
    active: { type: Boolean, default: true },
    report: Schema.Types.Mixed,
    error: String,
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);
schema.index(
  { projectId: 1, active: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
schema.index(
  { environment: 1, slot: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
export const AppDependencyAuditModel =
  mongoose.models.AppDependencyAudit ||
  mongoose.model("AppDependencyAudit", schema);
