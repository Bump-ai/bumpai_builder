import mongoose, { Schema } from "mongoose";
const scope = new Schema(
  {
    table: { type: String, required: true },
    actions: { type: [String], required: true },
  },
  { _id: false },
);
const fn = new Schema(
  {
    projectId: { type: String, required: true },
    name: { type: String, required: true },
    slot: { type: Number, required: true },
    revision: { type: Number, default: 0 },
    activeVersion: String,
    status: { type: String, enum: ["active", "paused"], default: "paused" },
  },
  { timestamps: true },
);
fn.index({ projectId: 1, name: 1 }, { unique: true });
fn.index(
  { projectId: 1, slot: 1 },
  { unique: true, partialFilterExpression: { slot: { $type: "number" } } },
);
const version = new Schema(
  {
    projectId: { type: String, required: true },
    name: { type: String, required: true },
    id: { type: String, required: true, unique: true },
    hash: { type: String, required: true },
    object: { type: String, required: true, select: false },
    sourcePath: String,
    backendEpoch: Number,
    auth: { type: String, enum: ["member", "public"], required: true },
    userScopes: [scope],
    serviceScopes: [scope],
    actor: { type: String, select: false },
  },
  { timestamps: true },
);
version.index({ projectId: 1, name: 1, createdAt: -1 });
const invocation = new Schema(
  {
    projectId: { type: String, required: true },
    name: { type: String, required: true },
    id: { type: String, required: true, unique: true },
    version: { type: String, required: true },
    caller: { type: String, select: false },
    result: { type: Schema.Types.Mixed, select: false },
    status: {
      type: String,
      enum: ["running", "succeeded", "failed", "timed_out"],
      required: true,
    },
    kind: { type: String, enum: ["user", "test", "job"], required: true },
    durationMs: Number,
    errorCode: String,
    logs: [{ _id: false, at: String, message: String }],
    expiresAt: { type: Date, expires: 0, required: true },
  },
  { timestamps: true, minimize: false },
);
invocation.add({
  requestHash: { type: String, required: true, select: false },
  secretGrant: { type: Schema.Types.Mixed, select: false },
  environment: { type: String, required: true },
  authEpoch: { type: Number, required: true, default: 1 },
});
invocation.index({ projectId: 1, name: 1, createdAt: -1 });
const slot = new Schema({
  key: { type: String, unique: true, required: true },
  owner: String,
  until: { type: Date, required: true },
});
export const AppFunction =
  mongoose.models.AppFunction || mongoose.model("AppFunction", fn);
export const AppFunctionVersion =
  mongoose.models.AppFunctionVersion ||
  mongoose.model("AppFunctionVersion", version);
export const AppFunctionInvocation =
  mongoose.models.AppFunctionInvocation ||
  mongoose.model("AppFunctionInvocation", invocation);
export const AppFunctionSlot =
  mongoose.models.AppFunctionSlot || mongoose.model("AppFunctionSlot", slot);
export const initializeFunctionModels = () =>
  Promise.all(
    [
      AppFunction,
      AppFunctionVersion,
      AppFunctionInvocation,
      AppFunctionSlot,
    ].map((model) => model.init()),
  );
