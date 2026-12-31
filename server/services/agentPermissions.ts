import mongoose from 'mongoose';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import Project, { type IProjectMetadata } from '../models/ProjectMetadata.mongoose.js';
import { AppDatabaseError } from './app-database/config.js';
import { agentPermissions, defaultAgentPermissions, agentPermissionForTool, type AgentPermissionKey, type AgentPermissions } from '../../src/lib/builder/agent-permissions.js';

import { isShopifyTool, shopifyActionFields, shopifyPermissions } from '../../src/lib/builder/shopify.js';
import { stripePermissions } from '../../src/lib/builder/stripe-payments.js';
import { ProjectShopify } from '../models/ProjectShopify.mongoose.js';
import { ProjectStripe } from '../models/ProjectStripe.mongoose.js';
import type { PaymentMode } from '../../src/lib/builder/stripe-payments.js';

const denyKeys = new Set<string>([...stripePermissions, ...shopifyPermissions].map(item => item.key));
const keys = new Set<string>(agentPermissions.map(({ key }) => key));
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
const denied = () => new AppDatabaseError('This Builder action is not available to your account.', 'AGENT_ACTION_FORBIDDEN', 403);
const invalid = () => new AppDatabaseError('Choose a valid Builder permission or action.', 'AGENT_ACTION_INVALID', 400);

export async function readAgentPermissions(workspaceId: string, userId: string, requireMember = true): Promise<AgentPermissions> {
  if (!validId(workspaceId) || !userId) throw denied();
  const member = await WorkspaceMember.findOne({ workspaceId, userId }).select('+agentPermissions').lean();
  if (!member && requireMember) throw denied();
  return { ...defaultAgentPermissions, ...member?.agentPermissions };
}

export async function writeAgentPermissions(workspaceId: string, userId: string, input: unknown) {
  if (!validId(workspaceId) || !userId) throw denied();
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const changes = Object.entries(input);
  if (!changes.length || changes.some(([key, value]) => !keys.has(key) || (value !== 'ask' && value !== 'allow' && !(value === 'deny' && denyKeys.has(key))))) throw invalid();
  const member = await WorkspaceMember.findOneAndUpdate({ workspaceId, userId }, {
    $set: Object.fromEntries(changes.map(([key, value]) => [`agentPermissions.${key}`, value])),
  }, { returnDocument: 'after' }).select('+agentPermissions').lean();
  if (!member) throw denied();
  return { ...defaultAgentPermissions, ...member.agentPermissions };
}

const pendingSchema = new mongoose.Schema({
  projectId: { type: String, required: true }, workspaceId: { type: String, required: true }, userId: { type: String, required: true },
  tool: { type: String, required: true }, input: { type: mongoose.Schema.Types.Mixed, required: true },
  status: { type: String, enum: ['pending', 'approved', 'running', 'completed', 'failed', 'skipped'], default: 'pending' },
  revision: String, expiresAt: { type: Date, required: true, expires: 0 },
  continuationId: String,
  shopifyConnectionId: String,
  stripeAccount: { mode: String, revision: String, accountId: String, chargesEnabled: Boolean },
}, { timestamps: true, minimize: false });
pendingSchema.index({ projectId: 1, userId: 1, continuationId: 1, tool: 1 });
export const AgentAction = mongoose.model('AgentAction', pendingSchema);
const revision = (project: IProjectMetadata) => JSON.stringify([project.lastCheckpointId, project.draftCheckpointRevision, project.internalPreviewRevision,
  project.publishedSubdomain, project.publishVisibility, project.customDomain, project.customDomainStatus, project.publishAllowedMembers]);
const recordFilter = (project: IProjectMetadata, userId: string, id: string) => ({ _id: id, userId, projectId: String(project._id), workspaceId: String(project.workspaceId), expiresAt: { $gt: new Date() } });

export async function requireAgentPublishAccess(project: IProjectMetadata, userId: string) {
  const [workspace, member] = await Promise.all([
    Workspace.findById(project.workspaceId).select('publishAccessLevel').lean(),
    WorkspaceMember.findOne({ workspaceId: project.workspaceId, userId }).select('role').lean(),
  ]);
  const level = workspace?.publishAccessLevel ?? 'admin';
  if (!workspace || !member || !(member.role === 'owner' || member.role === 'admin' && level !== 'owner' || member.role === 'editor' && level === 'editor')) throw denied();
}

export async function publishAgentProject(project: IProjectMetadata, userId: string, input: Record<string, unknown>, sourceEditOwner: AbortController) {
  await requireAgentPublishAccess(project, userId);
  const subdomain = input.subdomain ?? project.publishedSubdomain;
  if (typeof subdomain !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{1,48})[a-z0-9]$/.test(subdomain)) {
    throw new AppDatabaseError('Choose a valid subdomain before publishing.', 'AGENT_PUBLISH_SUBDOMAIN', 400);
  }
  if (project.publishedSubdomain && project.publishedSubdomain !== subdomain) throw new AppDatabaseError('Use the Publish panel to change the address of an existing site.', 'AGENT_PUBLISH_SUBDOMAIN', 409);
  if (!project.hasSuccessfulBuild || ['creating', 'restoring', 'archived'].includes(project.status)) throw new AppDatabaseError('Finish a successful build before publishing.', 'AGENT_PUBLISH_BUILD_REQUIRED', 409);
  const conflict = await Project.exists({ _id: { $ne: project._id }, publishedSubdomain: subdomain, publishedUrl: { $type: 'string', $ne: '' }, lastPublishedAt: { $exists: true, $ne: null } });
  if (conflict) throw new AppDatabaseError('This published address is already in use.', 'AGENT_PUBLISH_SUBDOMAIN', 409);
  const { PublishService } = await import('./PublishService.js');
  sourceEditOwner.signal.throwIfAborted();
  return { success: true, publishedUrl: await PublishService.publishProject(String(project.aiProjectId), userId, subdomain, { sourceEditOwner, expectedSourceRevision: project.draftCheckpointRevision }) };
}

export async function requestAgentApproval(project: IProjectMetadata, userId: string, tool: string, input: Record<string, unknown>, permission: AgentPermissionKey, continuationId?: string) {
  const encoded = JSON.stringify(input);
  if (!encoded || Buffer.byteLength(encoded) > 64_000) throw invalid();
  const shopifyConnection = isShopifyTool(tool) ? await ProjectShopify.findOne({ projectId: String(project._id) }).select('_id').lean() : null;
  const document = await AgentAction.create({ userId, projectId: String(project._id), workspaceId: String(project.workspaceId),
    tool, input: JSON.parse(encoded), continuationId, ...(shopifyConnection ? { shopifyConnectionId: String(shopifyConnection._id) } : {}), expiresAt: new Date(Date.now() + 30 * 60_000), ...(permission === 'publishProject' ? { revision: revision(project) } : {}) });
  const title = agentPermissions.find(entry => entry.key === permission)!.title;
  return { success: false, status: 'awaiting_user', connectorRequest: {
    id: String(document._id), kind: 'agent-approval', connectionId: String(project._id), name: title,
    ...(isShopifyTool(tool) ? { tool, shopifyFields: shopifyActionFields(input) } : {}),
    description: permission === 'publishProject' ? `Publish the current build to ${input.subdomain ?? project.publishedSubdomain ?? 'its configured address'}.` : `${title} for this project.`,
  }, instructions: 'Stop here and wait for the approval card. Do not retry or use another tool to bypass it.' };
}

export async function agentActionDecision(project: IProjectMetadata, userId: string, id: string, decision?: unknown) {
  if (!validId(id) || (decision !== undefined && (typeof decision !== 'string' || !['approve', 'always', 'skip'].includes(decision)))) throw invalid();
  const filter = recordFilter(project, userId, id);
  const pending = await AgentAction.findOne(filter).lean();
  if (!pending) return { status: 'expired' };
  if (decision === undefined) return { status: pending.status, details: pending.status === 'pending' ? pending.input : undefined };
  if (pending.status !== 'pending') return { status: pending.status };
  const permission = agentPermissionForTool(pending.tool, pending.input);
  if (!permission) throw invalid();
  if (decision !== 'skip' && permission === 'publishProject') {
    await requireAgentPublishAccess(project, userId);
    if (pending.revision !== revision(project)) throw new AppDatabaseError('The project changed. Ask the Builder to request publication again.', 'AGENT_ACTION_STALE', 409);
  }
  if (decision !== 'skip' && (await readAgentPermissions(String(project.workspaceId), userId, false))[permission] === 'deny') throw denied();
  const status = decision === 'skip' ? 'skipped' : 'approved';
  const changed = await AgentAction.updateOne({ ...filter, status: 'pending' }, { $set: { status } });
  if (!changed.modifiedCount) throw invalid();
  if (decision === 'always') await writeAgentPermissions(String(project.workspaceId), userId, { [permission]: 'allow' });
  return { status };
}

export async function claimAgentAction(project: IProjectMetadata, userId: string, id: string) {
  if (!validId(id)) throw invalid();
  const filter = { ...recordFilter(project, userId, id), status: 'approved' as const };
  const pending = await AgentAction.findOne(filter).lean();
  if (!pending) throw denied();
  // Older records omit empty argument objects. Only tools that take no input
  // can restore their saved approval from an omitted field.
  const input = (pending.input as Record<string, unknown> | undefined) ??
    (['enable_stripe', 'recommend_payment_provider', 'stripe_check_go_live', 'shopify_claim_store'].includes(pending.tool) ? {} : undefined);
  const permission = input && agentPermissionForTool(pending.tool, input);
  if (!permission) throw denied();
  if (isShopifyTool(pending.tool)) {
    const shopifyConnection = await ProjectShopify.findOne({ projectId: String(project._id) }).select('_id').lean();
    if (pending.shopifyConnectionId !== (shopifyConnection ? String(shopifyConnection._id) : undefined))
      throw new AppDatabaseError('The Shopify connection changed. Request approval again.', 'AGENT_ACTION_STALE', 409);
  }
  if (pending.tool === 'publish_current_project' && pending.revision !== revision(project)) throw new AppDatabaseError('The project changed. Request publication again.', 'AGENT_ACTION_STALE', 409);
  if ((await readAgentPermissions(String(project.workspaceId), userId, false))[permission] === 'deny') throw denied();
  if (!(await AgentAction.updateOne(filter, { $set: { status: 'running' } })).modifiedCount) throw denied();
  return { tool: pending.tool, input, continuationId: pending.continuationId,
    finish: (success: boolean, stripeAccount?: { mode: PaymentMode; revision: string; accountId: string; chargesEnabled: boolean }) => AgentAction.updateOne(
      { ...filter, status: 'running' }, { $set: { status: success ? 'completed' : 'failed', ...(success && stripeAccount ? { stripeAccount } : {}) }, $unset: { input: '' } },
    ) };
}

/** Reuse an already executed test lookup only within the approval chain and key revision. */
export async function completedStripeAccountLookup(project: IProjectMetadata, userId: string, continuationId: string) {
  const projectId = String(project._id);
  const connection = await ProjectStripe.findOne({ projectId, mode: 'test' }).select('accountId revision').lean();
  if (!connection) return;
  const action = await AgentAction.findOne({ projectId, workspaceId: String(project.workspaceId), userId, continuationId,
    tool: 'stripe_get_account_info', status: 'completed', expiresAt: { $gt: new Date() },
    'stripeAccount.mode': 'test', 'stripeAccount.revision': connection.revision, 'stripeAccount.accountId': connection.accountId,
  }).select('stripeAccount').lean();
  if (!action?.stripeAccount || typeof action.stripeAccount.chargesEnabled !== 'boolean') return;
  return { success: true, mode: 'test', accountId: connection.accountId, chargesEnabled: action.stripeAccount.chargesEnabled,
    reused: true, instructions: 'This account lookup already completed in the current Stripe setup. Continue with the next requested step.' };
}
