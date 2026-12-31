import mongoose, { Schema } from "mongoose";

const account = new Schema(
  {
    workspaceId: { type: String, required: true, index: true },
    ownerId: { type: String, required: true },
    name: { type: String, required: true },
    sharedWith: [String],
    shareWorkspace: { type: Boolean, default: false },
    method: { type: String, enum: ["key", "oauth"], required: true },
    scope: { type: String, required: true },
    credential: { type: Schema.Types.Mixed, required: true, select: false },
    expiresAt: Date,
    refreshingUntil: Date,
    reconnect: Boolean,
  },
  { timestamps: true },
);
const link = new Schema({
  _id: String,
  workspaceId: { type: String, required: true },
  accountId: { type: String, required: true, index: true },
  linkedBy: { type: String, required: true },
});
const pending = new Schema({
  _id: String,
  workspaceId: String,
  userId: String,
  name: String,
  scope: String,
  verifier: { type: String, required: true, select: false },
  clientId: String,
  redirectUri: String,
  sharedWith: [String],
  shareWorkspace: Boolean,
  expiresAt: { type: Date, required: true, expires: 0 },
});
const approval = new Schema({
  projectId: { type: String, required: true },
  workspaceId: { type: String, required: true },
  userId: { type: String, required: true },
  accountId: { type: String, required: true },
  message: { type: Schema.Types.Mixed, required: true, select: false },
  status: {
    type: String,
    default: "pending",
    enum: ["pending", "skipped", "sending", "accepted", "unconfirmed"],
  },
  receipt: String,
  expiresAt: { type: Date, required: true, expires: 0 },
});
export const ResendSendApproval = mongoose.model("ResendSendApproval", approval);
export const ResendAccount = mongoose.model("ResendAccount", account);
export const ResendLink = mongoose.model("ResendLink", link);
export const ResendOAuthState = mongoose.model("ResendOAuthState", pending);

const requestActivity = new Schema({
  projectId: { type: String, required: true },
  accountId: { type: String, required: true },
  source: { type: String, enum: ["App", "Chat", "Setup"], required: true },
  operation: { type: String, required: true },
  outcome: { type: String, enum: ["Succeeded", "Failed", "Cancelled"], required: true },
  duration: Number,
  at: { type: Date, default: Date.now, expires: "30d" },
});
requestActivity.index({ projectId: 1, at: -1 });
export const ResendActivity = mongoose.model("ResendActivity", requestActivity);
