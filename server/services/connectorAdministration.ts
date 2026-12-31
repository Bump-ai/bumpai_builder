import mongoose, { type ClientSession } from 'mongoose';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import Subscription from '../models/WorkspaceSubscription.mongoose.js';
import Project from '../models/ProjectMetadata.mongoose.js';
import { ResendAccount } from '../models/Resend.mongoose.js';
import { GitHubAccount } from '../models/GitHub.mongoose.js';
import { SearchConsoleConnection } from '../models/ProjectSearchConsole.mongoose.js';
import { effectivePolicy, governedConnectors, mayCreate, type GovernedConnector, type CreationPolicy, type AdministrationState } from '../../src/lib/builder/connector-administration.js';
import { AppDatabaseError } from './app-database/config.js';

async function hasTeam(workspaceId: string, session?: ClientSession) {
  return Boolean(await Subscription.exists({ workspaceId, planId: 'team', status: { $in: ['active', 'trialing'] } }).session(session ?? null));
}

async function connectorInUse(workspaceId: string, connector: GovernedConnector, session?: ClientSession) {
  const db = session ?? null;
  if (connector === 'resend') return Boolean(await ResendAccount.exists({ workspaceId }).session(db));
  if (connector === 'github') return Boolean(await GitHubAccount.exists({ workspaceId, kind: 'api' }).session(db));
  if (await SearchConsoleConnection.exists({ workspaceId }).session(db)) return true;
  // Project-only credentials predate workspace connections. Their IDs are project IDs.
  const legacy = await SearchConsoleConnection.distinct('_id', { workspaceId: { $exists: false } }).session(db);
  return legacy.length > 0 && Boolean(await Project.exists({ workspaceId, _id: { $in: legacy } }).session(db));
}

export async function administrationState(workspaceId: string, saved: Partial<Record<GovernedConnector, CreationPolicy>> = {}): Promise<AdministrationState> {
  const team = await hasTeam(workspaceId);
  const entries = await Promise.all(governedConnectors.map(async id => [id, { policy: effectivePolicy(team, saved[id]), inUse: await connectorInUse(workspaceId, id) }]));
  return { team, policies: Object.fromEntries(entries) as AdministrationState['policies'] };
}

export async function canCreateConnection(workspaceId: string, userId: string, connector: GovernedConnector, session?: ClientSession) {
  const workspace = await Workspace.findById(workspaceId).select('connectorCreation').session(session ?? null).lean();
  if (!workspace) return false;
  const member = await WorkspaceMember.findOne({ workspaceId, userId }).select('role').session(session ?? null).lean();
  return mayCreate(member?.role, effectivePolicy(await hasTeam(workspaceId, session), workspace.connectorCreation?.[connector]));
}
export async function requireCreation(workspaceId: string, userId: string, connector: GovernedConnector, session?: ClientSession) {
  if (!await canCreateConnection(workspaceId, userId, connector, session))
    throw new AppDatabaseError('Your workspace restricts who can create this connection.', 'CONNECTOR_CREATION_RESTRICTED', 403);
}

// Serialize policy edits and credential insertion, including a callback already in flight.
async function lockWorkspace(workspaceId: string, session: ClientSession) {
  const result = await Workspace.updateOne({ _id: workspaceId }, { $inc: { connectorPolicyRevision: 1 } }, { session });
  if (!result.matchedCount) throw new AppDatabaseError('Workspace not found.', 'WORKSPACE_MISSING', 404);
}
export async function createUnderPolicy<T>(workspaceId: string, userId: string, connector: GovernedConnector, save: (session: ClientSession) => Promise<T>) {
  return mongoose.connection.transaction(async session => {
    await lockWorkspace(workspaceId, session);
    await requireCreation(workspaceId, userId, connector, session);
    return save(session);
  });
}
export async function updateCreationPolicies(workspaceId: string, userId: string, ids: GovernedConnector[], policy: CreationPolicy) {
  return mongoose.connection.transaction(async session => {
    await lockWorkspace(workspaceId, session);
    const admin = await WorkspaceMember.exists({ workspaceId, userId, role: { $in: ['owner', 'admin'] } }).session(session);
    if (!admin || !await hasTeam(workspaceId, session))
      throw new AppDatabaseError('An owner or admin on an active Team plan can change connection availability.', 'CONNECTOR_ADMIN_REQUIRED', 403);
    const blocked: GovernedConnector[] = [];
    const changes: Record<string, CreationPolicy> = {};
    for (const id of ids) {
      if (policy === 'none' && await connectorInUse(workspaceId, id, session)) blocked.push(id);
      else changes['connectorCreation.' + id] = policy;
    }
    if (Object.keys(changes).length) await Workspace.updateOne({ _id: workspaceId }, { $set: changes }, { session });
    return blocked;
  });
}
