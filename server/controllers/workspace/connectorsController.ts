import type { Request, Response } from 'express';
import { hasPaidWorkspacePlan } from '../../billing/entitlements.js';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { SupabaseConnection, SupabaseOrganizationGrant } from '../../models/SupabaseConnection.mongoose.js';

import { administrationState, updateCreationPolicies } from '../../services/connectorAdministration.js';
import { creationPolicies, governedConnectors } from '../../../src/lib/builder/connector-administration.js';
import { AppDatabaseError } from '../../services/app-database/config.js';

export async function connectorAdministration(req: Request, res: Response) {
  const { workspaceId } = req.params;
  res.set('Cache-Control', 'private, no-store');
  if (typeof workspaceId !== 'string' || !/^[a-f0-9]{24}$/.test(workspaceId)) return res.status(404).json({ error: 'Workspace not found.' });
  const member = await WorkspaceMember.findOne({ workspaceId, userId: req.userId }).select('role').lean();
  if (!member) return res.status(403).json({ error: 'Workspace membership is required.' });
  const canManage = ['owner', 'admin'].includes(member.role);
  if (!canManage) return res.status(403).json({ error: 'Workspace administration requires an owner or admin.' });
  let blocked: string[] = [];
  if (req.method === 'PATCH') {
    const { connectors, policy } = req.body ?? {};
    if (!Array.isArray(connectors) || !connectors.length || connectors.length > governedConnectors.length ||
        !creationPolicies.includes(policy) || connectors.some(id => !governedConnectors.includes(id)) || new Set(connectors).size !== connectors.length)
      return res.status(400).json({ error: 'Choose supported connectors and an availability setting.' });
    try { blocked = await updateCreationPolicies(workspaceId, req.userId!, connectors, policy); }
    catch (error) {
      if (error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
  }
  const workspace = await Workspace.findById(workspaceId).select('name connectorCreation stripeConnectorEnabled shopifyConnectorEnabled supabaseConnectorEnabled').lean();
  if (!workspace) return res.status(404).json({ error: 'Workspace not found.' });
  const state = await administrationState(workspaceId, workspace.connectorCreation);
  return res.json({ ...state, name: workspace.name, blocked, canManage, paid: await hasPaidWorkspacePlan(workspaceId),
    enabled: { stripe: workspace.stripeConnectorEnabled !== false, shopify: workspace.shopifyConnectorEnabled !== false, supabase: workspace.supabaseConnectorEnabled !== false } });
}

export async function workspaceConnectors(req: Request, res: Response) {
  const { workspaceId } = req.params;
  res.set('Cache-Control', 'private, no-store');
  if (typeof workspaceId !== 'string' || !/^[a-f0-9]{24}$/.test(workspaceId)) return res.status(404).json({ error: 'Workspace not found.' });
  const member = await WorkspaceMember.findOne({ workspaceId, userId: req.userId }).select('role').lean();
  if (!member) return res.status(403).json({ error: 'Workspace membership is required.' });
  const canManage = ['owner', 'admin'].includes(member.role);
  const changing = req.method === 'PATCH';
  if (changing && !canManage) return res.status(403).json({ error: 'Only workspace owners and admins can manage connectors.' });
  if (changing && typeof req.body?.supabaseEnabled !== 'boolean') {
    return res.status(400).json({ error: 'Choose whether Supabase is enabled.' });
  }
  const hasPaidPlan = await hasPaidWorkspacePlan(workspaceId);
  if (changing && !hasPaidPlan) {
    return res.status(403).json({ error: 'Connector settings require an active Solo or Team plan for this workspace.' });
  }
  const [workspace, legacy, linked] = await Promise.all([
    (changing ? Workspace.findByIdAndUpdate(workspaceId, { supabaseConnectorEnabled: req.body.supabaseEnabled }, { new: true })
      : Workspace.findById(workspaceId)).select('name supabaseConnectorEnabled').lean(),
    SupabaseConnection.exists({ workspaceId, status: 'connected' }),
    SupabaseOrganizationGrant.exists({ workspaceId, status: 'connected' }),
  ]);
  if (!workspace) return res.status(404).json({ error: 'Workspace not found.' });
  return res.json({ name: workspace.name, canManage, hasPaidPlan, supabaseEnabled: workspace.supabaseConnectorEnabled !== false, supabaseLinked: Boolean(linked || legacy) });
}
