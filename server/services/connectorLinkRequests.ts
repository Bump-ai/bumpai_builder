import { canCreateConnection } from './connectorAdministration.js';
import { linkResend, resendState } from './resend/connections.js';
import mongoose from 'mongoose';
import { ConnectorLinkRequestModel } from '../models/ConnectorLinkRequest.mongoose.js';
import type { IProjectMetadata } from '../models/ProjectMetadata.mongoose.js';
import { projectConnectorNames, type ConnectorLinkRequest, type ConnectorLinkState, type ProjectConnectorId } from '../../src/lib/builder/connectors.js';
import { stripeConfigured, stripeEnabled } from './stripe-payments/config.js';
import { shopifyConfigured, shopifyEnabled } from './shopify/connection.js';
import { ProjectShopify } from '../models/ProjectShopify.mongoose.js';
import { AppDatabaseError } from './app-database/config.js';
import { setGitHubApiLink } from './github/accounts.js';
import { githubApiState } from './github/gateway.js';
import { connectorState, setSearchConsoleLink } from './seo/connector.js';

export async function requestConnectorLink(project: IProjectMetadata, userId: string, connector: ProjectConnectorId, description: string, setup?: string,
  shopifyCheckpoint?: { tool: string; input: Record<string, unknown>; completed: number }) {
  const request = await ConnectorLinkRequestModel.create({
    projectId: String(project._id), userId, connector,
    ...(connector === 'shopify' && (setup === 'new' || setup === 'existing') ? { setup, shopifyCheckpoint } : {}), expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
  });
  const connectorRequest: ConnectorLinkRequest = { id: String(request._id), kind: 'link', connector, name: projectConnectorNames[connector], description,
    ...(setup === 'new' || setup === 'existing' ? { setup } : {}) };
  return { success: false, status: 'awaiting_user', connectorRequest,
    instructions: 'The user has a card to link or create a connection. Wait for their choice before retrying this operation.' };
}

export async function connectorLinkDecision(project: IProjectMetadata, userId: string, role: string | undefined, id: string, input?: unknown): Promise<ConnectorLinkState> {
  const unavailable = () => new AppDatabaseError('This connection request is unavailable.', 'CONNECTOR_LINK_REQUEST_UNAVAILABLE', 404);
  if (!userId || !/^[a-f0-9]{24}$/.test(id)) throw unavailable();
  const scope = { _id: id, projectId: String(project._id), userId };
  const request = await ConnectorLinkRequestModel.findOne(scope).lean();
  if (!request) throw unavailable();
  const allowed = request.connector === 'github' || request.connector === 'shopify' && await ProjectShopify.exists({ projectId: scope.projectId }) ? ['owner', 'admin', 'editor'] : ['owner', 'admin'];
  if (!role || !allowed.includes(role)) throw unavailable();
  if (request.status !== 'pending') return { status: request.status, canCreate: false, connections: [] };
  if (request.expiresAt <= new Date()) return { status: 'expired', canCreate: false, connections: [] };

  if (request.connector === 'stripe' || request.connector === 'shopify') {
    const workspaceId = String(project.workspaceId);
    if (input === undefined) return { status: 'pending', canCreate: request.connector === 'stripe'
      ? stripeConfigured() && await stripeEnabled(workspaceId) : shopifyConfigured() && await shopifyEnabled(workspaceId), connections: [] };
    if ((input as { decision?: unknown } | null)?.decision !== 'skip') throw unavailable();
    const skipped = await ConnectorLinkRequestModel.updateOne({ ...scope, status: 'pending', expiresAt: { $gt: new Date() } }, { $set: { status: 'skipped' } });
    if (!skipped.modifiedCount) throw unavailable();
    return { status: 'skipped', canCreate: false, connections: [] };
  }

  if (input === undefined) {
    if (request.connector === 'resend') {
      const state = await resendState(String(project.workspaceId), userId, scope.projectId);
      return { status: 'pending', canCreate: !!state.canCreate, connections: state.connections.filter(item => !item.reconnect)
        .map(item => ({ id: item.id, name: item.name, visibility: item.sharing === 'private' ? 'private' : 'shared' })) };
    }
    if (request.connector === 'github') {
      const state = await githubApiState(project, userId);
      return { status: 'pending', canCreate: await canCreateConnection(String(project.workspaceId), userId, 'github'), connections: state.connections.filter(item => item.status === 'connected')
        .map(item => ({ id: item.id, name: item.name, visibility: item.sharing === 'shared' ? 'shared' : 'private' })) };
    }
    const state = await connectorState(project, userId);
    return { status: 'pending', canCreate: state.configured && !!state.canCreate, connections: state.connections.filter(item => item.status === 'connected')
      .map(item => ({ id: item.id, name: item.name, visibility: item.sharing === 'private' ? 'private' : 'shared' })) };
  }

  const { decision, connectionId } = (input ?? {}) as { decision?: unknown; connectionId?: unknown };
  if (decision !== 'skip' && (decision !== 'link' || typeof connectionId !== 'string' || !/^[a-f0-9]{24}$/.test(connectionId))) {
    throw new AppDatabaseError('Choose a connection to link or skip this request.', 'CONNECTOR_LINK_INPUT', 400);
  }
  const status = decision === 'link' ? 'linked' : 'skipped';
  // Save the project link and the card decision together. A competing Skip or
  // Link click cannot change the project after the request has been resolved.
  await mongoose.connection.transaction(async session => {
    const claimed = await ConnectorLinkRequestModel.updateOne({ ...scope, status: 'pending', expiresAt: { $gt: new Date() } }, { $set: { status } }, { session });
    if (!claimed.modifiedCount) throw new AppDatabaseError('This connection request has already been handled or expired.', 'CONNECTOR_LINK_REQUEST_STALE', 409);
    if (decision !== 'link' || typeof connectionId !== 'string') return;
    if (request.connector === 'resend') await linkResend(scope.projectId, String(project.workspaceId), userId, connectionId, session);
    else if (request.connector === 'github') await setGitHubApiLink(project, userId, connectionId, session, true);
    else await setSearchConsoleLink(project, userId, connectionId, session);
  });
  return { status, canCreate: false, connections: [] };
}
