import mongoose, { Schema } from "mongoose";
const binding = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, required: true, unique: true },
    environment: { type: String, required: true },
    databaseName: { type: String, required: true, select: false },
    status: {
      type: String,
      enum: [
        "provisioning",
        "ready",
        "paused",
        "failed",
        "removing",
        "removed",
        "purging",
      ],
      required: true,
    },
    removalId: String,
    removedAt: Date,
    recoverUntil: Date,
    purgedAt: Date,
    removalBackupId: String,
    removalLeaseUntil: Date,
    authStorage: {
      type: String,
      enum: ["mongo", "postgres"],
      default: "mongo",
    },
    authEpoch: { type: Number, default: 1 },
    diskBytes: Number,
    diskSampledAt: Date,
    databaseClientEnabled: { type: Boolean, default: false },
    databaseRequired: { type: Boolean, default: false },
    policyWarning:{type:new Schema({kind:String,status:String,revision:Number,contractHash:String,failedRounds:Number,issues:[String],recommendation:String},{_id:false}),default:undefined},
    functionClientEnabled: { type: Boolean, default: false },
    lastError: String,
    maintenanceLeaseUntil: Date,
    maintenanceOwner: String,
    lastBackupAt: Date,
    maintenanceAfter: Date,
    maintenanceGuestCursor: String,
    maintenanceError: String,
    lastDatabaseAccessAt: Date,
    idlePausePending: Boolean,
    idlePausedAt: Date,
    databaseHoursInitialized: Boolean,
  },
  { timestamps: true },
);
export const AppDatabaseBinding =
  mongoose.models.AppDatabaseBinding ||
  mongoose.model("AppDatabaseBinding", binding);
// Routing hints only, never authoritative account/grant/session contents.
const locator = new Schema({
  key: { type: String, unique: true, required: true },
  projectId: { type: String, required: true },
  expiresAt: { type: Date, expires: 0 },
});
export const AppAuthLocator =
  mongoose.models.AppAuthLocator || mongoose.model("AppAuthLocator", locator);
const authStorage = new Schema(
  {
    projectId: { type: String, unique: true, required: true },
    storage: { type: String, enum: ["mongo", "postgres"], default: "mongo" },
    migrating: { type: Boolean, default: false },
    recoveryId: String,
    recoveryUntil: Date,
    recoveryPreviousPaused: Boolean,
    recoveryBackupId: String,
    recoverySafetyBackupId: String,
    reconcileOwner: String,
    leases: [{ _id: false, id: String, expiresAt: Date }],
  },
  { timestamps: true },
);
export const AppAuthStorage =
  mongoose.models.AppAuthStorage ||
  mongoose.model("AppAuthStorage", authStorage);
const backup = new Schema({
  projectId: { type: String, required: true, index: true },
  id: { type: String, required: true, unique: true },
  revision: Number,
  sizeBytes: Number,
  checksum: { type: String, select: false },
  object: { type: String, select: false },
  generation: { type: String, select: false },
  formatVersion: { type: Number, default: 1 },
  status: {
    type: String,
    enum: ["creating", "ready", "failed"],
    required: true,
  },
  createdAt: { type: Date, default: Date.now },
});
export const AppDatabaseBackup =
  mongoose.models.AppDatabaseBackup ||
  mongoose.model("AppDatabaseBackup", backup);
const uiIntent = new Schema(
  {
    projectId: { type: String, required: true, unique: true },
    id: { type: String, required: true },
    revision: { type: Number, required: true },
    prompt: { type: String, required: true },
    status: {
      type: String,
      enum: ["pending", "dispatched", "applied"],
      required: true,
    },
  },
  { timestamps: true },
);
export const AppAuthUiIntent =
  mongoose.models.AppAuthUiIntent ||
  mongoose.model("AppAuthUiIntent", uiIntent);
const queryOperation = new Schema(
  {
    projectId: { type: String, required: true },
    id: { type: String, required: true },
    actor: { type: String, required: true },
    status: {
      type: String,
      enum: [
        "pending",
        "running",
        "cancelling",
        "cancelled",
        "completed",
        "failed",
      ],
      required: true,
    },
    mode: { type: String, enum: ["read", "write", "schema"], required: true },
    hash: String,
    tables: [String],
    pid: { type: Number, select: false },
    backendStart: { type: String, select: false },
    rowCount: Number,
    durationMs: Number,
    errorCode: String,
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);
queryOperation.index({ projectId: 1, id: 1 }, { unique: true });
queryOperation.index({ projectId: 1, createdAt: -1 });
export const AppDatabaseQuery =
  mongoose.models.AppDatabaseQuery ||
  mongoose.model("AppDatabaseQuery", queryOperation);
const metric = new Schema({
  projectId: { type: String, required: true },
  bucket: { type: Date, required: true },
  kind: { type: String, required: true },
  count: { type: Number, default: 0 },
  errorCount: { type: Number, default: 0 },
  durationMs: { type: Number, default: 0 },
  maxDurationMs: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, expires: 0 },
});
metric.index({ projectId: 1, bucket: 1, kind: 1 }, { unique: true });
export const AppBackendMetric =
  mongoose.models.AppBackendMetric ||
  mongoose.model("AppBackendMetric", metric);
