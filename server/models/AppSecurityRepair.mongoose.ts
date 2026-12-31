import mongoose, { Schema } from "mongoose";
const schema = new Schema(
  {
    id: { type: String, required: true, unique: true },
    projectId: { type: Schema.Types.ObjectId, required: true, index: true },
    actor: { type: String, required: true },
    environment: { type: String, required: true },
    kind: { type: String, required: true },
    scanId: { type: String, required: true },
    selection: { type: [String], required: true },
    message: { type: String, required: true },
    items: { type: [Schema.Types.Mixed], required: true },
    instructions: { type: String, required: true },
    sessionId: String,
    generationId: String,
    admittedAt: Date,
    outcomes: { type: Schema.Types.Mixed, default: {} },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);
export const AppSecurityRepairModel =
  mongoose.models.AppSecurityRepair ||
  mongoose.model("AppSecurityRepair", schema);
