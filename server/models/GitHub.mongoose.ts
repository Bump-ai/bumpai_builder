import mongoose, { Schema } from 'mongoose';

const oauthStateSchema = new Schema({
  _id: String,
  userId: { type: String, required: true },
  workspaceId: { type: String, required: true },
  kind: { type: String, enum: ['git', 'api'], required: true },
  verifier: String,
  returnTo: String,
  shareWorkspace: Boolean,
  sharedWith: [String],
  label: String,
  accountId: String,
  expiresAt: { type: Date, required: true, expires: 0 },
});

const accountSchema = new Schema({
  userId: { type: String, required: true },
  workspaceId: { type: String, required: true },
  kind: { type: String, enum: ['git', 'api'], required: true },
  login: { type: String, required: true },
  githubId: { type: Number, required: true },
  label: String,
  scopes: [String],
  method: { type: String, enum: ['oauth', 'token'], default: 'oauth' },
  allowWrites: { type: Boolean, default: false },
  shareWorkspace: { type: Boolean, default: false },
  sharedWith: [String],
  enabled: { type: Boolean, default: true },
  needsReconnect: { type: Boolean, default: false },
  credential: { type: Schema.Types.Mixed, select: false },
}, { timestamps: true });
accountSchema.index({ workspaceId: 1, userId: 1, kind: 1, githubId: 1 }, { unique: true, partialFilterExpression: { kind: 'git' }, name: 'github_git_identity' });

const repoSchema = new Schema({
  projectId: { type: String, required: true, unique: true },
  workspaceId: { type: String, required: true },
  accountId: { type: String, required: true },
  installationId: { type: Number, required: true },
  repoId: Number,
  owner: { type: String, required: true },
  name: { type: String, required: true },
  branch: { type: String, required: true },
  head: String,
  checkpoint: String,
  recoveryBranch: String,
  nextBranch: String,
  status: { type: String, enum: ['initializing', 'syncing', 'synced', 'ahead', 'diverged', 'reconnect', 'error'], required: true },
  checkedAt: Date,
  syncedAt: Date,
  nextSyncAt: { type: Date, default: Date.now, index: true },
}, { timestamps: true });
repoSchema.index({ repoId: 1, installationId: 1 });

const apiLinkSchema = new Schema({
  projectId: { type: String, required: true, unique: true },
  workspaceId: { type: String, required: true },
  accountId: { type: String, required: true },
});

export const GitHubOAuthState = mongoose.model('GitHubOAuthState', oauthStateSchema);
export const GitHubAccount = mongoose.model('GitHubAccount', accountSchema);
export const GitHubRepository = mongoose.model('GitHubRepository', repoSchema);
export const GitHubApiLink = mongoose.model('GitHubApiLink', apiLinkSchema);

const approvalSchema = new Schema({
  projectId: { type: String, required: true }, workspaceId: { type: String, required: true }, userId: { type: String, required: true },
  accountId: { type: String, required: true }, accountVersion: Date,
  requestKey: { type: String, required: true }, operation: { type: String, required: true }, input: { type: Schema.Types.Mixed, required: true },
  status: { type: String, enum: ['pending', 'running', 'completed', 'failed', 'skipped'], default: 'pending' },
  result: Schema.Types.Mixed, expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });
export const GitHubApproval = mongoose.model('GitHubApproval', approvalSchema);
