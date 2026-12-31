import mongoose, { Schema } from "mongoose";
const settings = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, required: true, unique: true },
    methods: {
      type: [String],
      enum: ["email", "google", "bump", "apple", "microsoft"],
      default: [],
    },
    signupEnabled: { type: Boolean, default: true },
    allowAnonymous: { type: Boolean, default: false },
    accountPolicy: Schema.Types.Mixed,
    configRevision: { type: Number, default: 0 },
    uiIntent: Schema.Types.Mixed,
  },
  { timestamps: true },
);
const user = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, required: true, index: true },
    email: { type: String, required: true },
    name: { type: String, default: "" },
    passwordHash: { type: String, select: false },
    credentialRevision: { type: Number, default: 0 },
    isAnonymous: { type: Boolean, default: false },
    guestExpiresAt: Date,
    emailVerifiedAt: Date,
    identityVerifiedAt: Date,
    lastSignInAt: Date,
    invitedAt: Date,
    confirmationSentAt: Date,
    suspendedAt: Date,
    bumpSubject: { type: String, select: false },
    googleSubject: { type: String, select: false },
    appleSubject: { type: String, select: false },
    microsoftSubject: { type: String, select: false },
    methods: { type: [String], default: [] },
  },
  { timestamps: true },
);
user.index({ projectId: 1, email: 1 }, { unique: true });
user.index(
  { projectId: 1, bumpSubject: 1 },
  {
    unique: true,
    partialFilterExpression: { bumpSubject: { $type: "string" } },
  },
);
user.index(
  { projectId: 1, googleSubject: 1 },
  {
    unique: true,
    partialFilterExpression: { googleSubject: { $type: "string" } },
  },
);
for (const field of ["appleSubject", "microsoftSubject"])
  user.index(
    { projectId: 1, [field]: 1 },
    { unique: true, partialFilterExpression: { [field]: { $type: "string" } } },
  );
const session = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  projectId: { type: Schema.Types.ObjectId, required: true },
  userId: { type: Schema.Types.ObjectId, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  authenticatedAt: Date,
  credentialRevision: Number,
});
const request = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  phase: { type: String, required: true },
  projectId: { type: Schema.Types.ObjectId, required: true },
  userId: Schema.Types.ObjectId,
  subject: String,
  email: String,
  name: String,
  callback: String,
  popup: Boolean,
  challenge: String,
  sessionHash: String,
  state: String,
  verifier: { type: String, select: false },
  nonce: { type: String, select: false },
  emailVerified: Boolean,
  expiresAt: { type: Date, required: true, expires: 0 },
  passwordHash: { type: String, select: false },
  credentialRevision: Number,
  otpHash: { type: String, select: false },
  attempts: { type: Number, default: 0 },
  changeId: String,
  oldEmail: String,
  newEmail: String,
  oldConfirmedAt: Date,
  newConfirmedAt: Date,
  requireOld: Boolean,
  upgradeGuest: Boolean,
});
const mail = new Schema({
  projectId: Schema.Types.ObjectId,
  recipient: String,
  subject: String,
  text: String,
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, expires: 0 },
});
export const AppAuthSettings =
  mongoose.models.AppAuthSettings ||
  mongoose.model("AppAuthSettings", settings);
export const AppUser =
  mongoose.models.AppUser || mongoose.model("AppUser", user);
export const AppSession =
  mongoose.models.AppSession || mongoose.model("AppSession", session);
export const AppAuthRequest =
  mongoose.models.AppAuthRequest || mongoose.model("AppAuthRequest", request);
export const AppDevMail =
  mongoose.models.AppDevMail || mongoose.model("AppDevMail", mail);
const budget = new Schema({
  key: { type: String, unique: true, required: true },
  count: { type: Number, required: true },
  expiresAt: { type: Date, expires: 0, required: true },
});
export const AppEmailBudget =
  mongoose.models.AppEmailBudget || mongoose.model("AppEmailBudget", budget);
