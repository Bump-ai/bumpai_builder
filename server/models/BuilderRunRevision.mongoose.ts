import mongoose from "mongoose";

const schema = new mongoose.Schema({
  projectId: { type: String, required: true },
  sessionId: { type: String, required: true },
  requestId: { type: String, required: true },
  title: { type: String, maxlength: 76 },
  beforeCheckpointId: String,
  afterCheckpointId: String,
  sourceRevision: String,
  previewId: String,
  previewStorageUserId: String,
  previewSourceRevision: String,
  directCodePaths: { type: [String], default: undefined },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date, required: true },
  outcome: { type: String, enum: ["completed", "cancelled", "failed"], required: true },
  creditsUsed: Number,
  firstGeneration: Boolean,
  generatedBy: String,
  platformCreditValueUsd: { type: Number, min: 0 },
  feedback: { type: Map, of: String, select: false },
  feedbackDetails: { type: Map, of: new mongoose.Schema({
    actorId: String,
    reasons: [String],
    comment: { type: String, maxlength: 2000 },
    updatedAt: Date,
  }, { _id: false }), select: false },
  feedbackUpdatedAt: Date,
}, { versionKey: false });
schema.index({ projectId: 1, requestId: 1 }, { unique: true });
schema.index({ projectId: 1, previewId: 1 });
schema.index({ feedbackUpdatedAt: -1 });

export default mongoose.models.BuilderRunRevision ||
  mongoose.model("BuilderRunRevision", schema);
