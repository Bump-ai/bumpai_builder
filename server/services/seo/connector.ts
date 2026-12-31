import { requireProjectOwnerAudience } from '../connectionSharing.js';
import { canCreateConnection } from '../connectorAdministration.js';
import { SearchConsoleConnection, SearchConsoleLink, ConnectorApproval } from "../../models/ProjectSearchConsole.mongoose.js";
import Project, { type IProjectMetadata } from "../../models/ProjectMetadata.mongoose.js";
import { Profile } from "../../models/Profile.mongoose.js";
import WorkspaceMember from "../../models/WorkspaceMember.mongoose.js";
import { checkProjectAccess } from "../../utils/workspaceUtils.js";
import { AppDatabaseError } from "../app-database/config.js";
import { getConnection, tokens, searchConsoleConfigured, searchConsoleRead, searchConsoleSetup, searchConsoleQuery, searchConsoleInspectionUrl, searchConsoleSiteConstraints } from "./searchConsole.js";
import { publicSeoUrl } from "./projectReview.js";
import { GOOGLE_SCOPES, normalizeGoogleScope, type ConnectorRequest, type ConnectorState, type GatewayOperation, type ConnectorSearchQuery } from "../../../src/lib/builder/connectors.js";
import { useSearchConsoleBroker, searchConsoleBroker } from './broker.js';
import type { ClientSession } from 'mongoose';

type Connection = NonNullable<Awaited<ReturnType<typeof getConnection>>>;
const deny = () => new AppDatabaseError("This connection is not available to your account.", "CONNECTOR_FORBIDDEN", 403);
const invalid = () => new AppDatabaseError("Choose a valid connection option.", "CONNECTOR_INPUT", 400);
const objectId = (value: unknown): value is string => typeof value === "string" && /^[a-f\d]{24}$/.test(value);

// Claim legacy project-only credentials without widening their access.
async function migrate(project: IProjectMetadata) {
  const legacy = await SearchConsoleConnection.findOne({ _id: String(project._id), ownerId: { $exists: false } }).lean();
  if (!legacy) return;
  await SearchConsoleLink.updateOne({ _id: String(project._id) }, { $setOnInsert: { connectionId: legacy._id, site: legacy.site, verificationToken: legacy.verificationToken } }, { upsert: true });
  await SearchConsoleConnection.updateOne({ _id: String(project._id), ownerId: { $exists: false } }, {
    $set: { ownerId: project.userId, workspaceId: String(project.workspaceId), name: "Google Search Console", approval: "ask", enabled: true },
  });
}

export async function canUseConnection(connection: Connection, project: IProjectMetadata, userId: string) {
  if (connection.workspaceId !== String(project.workspaceId)) return false;
  if (connection.ownerId === userId) return true;
  const member = await WorkspaceMember.exists({ workspaceId: project.workspaceId, userId });
  return Boolean(member && (connection.shareWorkspace || connection.sharedWith?.includes(userId)));
}

export async function requireConnection(project: IProjectMetadata, userId: string, id?: string, owner = false) {
  await migrate(project);
  if (id !== undefined && !objectId(id)) throw invalid();
  const connection = id ? await SearchConsoleConnection.findById(id).lean() : await getConnection(project);
  if (!connection || !await canUseConnection(connection, project, userId) || owner && connection.ownerId !== userId) throw deny();
  return connection;
}

async function people(ids: string[]) {
  const profiles = await Profile.find({ auth0Id: { $in: ids }, deletedAt: null }).select("auth0Id name email").lean();
  return ids.map(userId => {
    const profile = profiles.find(item => item.auth0Id === userId);
    return { userId, name: profile?.name || "Workspace member", email: profile?.email || "" };
  });
}

export async function connectorState(project: IProjectMetadata, userId: string): Promise<ConnectorState> {
  if (useSearchConsoleBroker()) return searchConsoleBroker('state', { projectId: String(project._id), userId });
  await migrate(project);
  const access = await checkProjectAccess(project, userId);
  if (!access.hasAccess) throw deny();
  return connectionsFor(String(project.workspaceId), userId, project, ["owner", "admin"].includes(access.role));
}

export async function searchWorkspaceAccess(workspaceId: string, userId: string, manage = false) {
  if (!objectId(workspaceId)) throw invalid();
  const member = await WorkspaceMember.findOne({ workspaceId, userId }).select("role").lean();
  const canManage = Boolean(member && ["owner", "admin", "editor"].includes(member.role));
  if (!member || (manage && !canManage)) throw deny();
  return canManage;
}

export async function workspaceConnectorState(workspaceId: string, userId: string): Promise<ConnectorState> {
  if (useSearchConsoleBroker()) return searchConsoleBroker('workspace-state', { workspaceId, userId });
  return connectionsFor(workspaceId, userId, undefined, await searchWorkspaceAccess(workspaceId, userId));
}

async function connectionsFor(workspaceId: string, userId: string, project: IProjectMetadata | undefined, canManage: boolean): Promise<ConnectorState> {
  const member = await WorkspaceMember.exists({ workspaceId, userId });
  const connections = await SearchConsoleConnection.find({ workspaceId, $or: [
    { ownerId: userId }, ...(member ? [{ sharedWith: userId }, { shareWorkspace: true }] : []),
  ] }).lean();
  const current = project && await getConnection(project);
  const members = member || canManage ? await WorkspaceMember.find({ workspaceId }).select("userId").lean() : [];
  const identities = await people([...new Set([...members.map(item => item.userId), ...connections.map(item => item.ownerId!)])]);
  return { canCreate: canManage && await canCreateConnection(workspaceId, userId, 'google_search_console'), configured: searchConsoleConfigured(), published: Boolean(project && publicSeoUrl(project)), canManage,
    currentId: connections.some(item => item._id === current?._id) ? current?._id : undefined, members: identities,
    connections: await Promise.all(connections.map(async connection => {
      let scopes: string[] = [], status: "connected" | "reconnect" | "disabled" = connection.enabled === false ? "disabled" : "connected";
      if (connection.enabled !== false) try { scopes = (await tokens(connection, false)).scopes.filter(scope => GOOGLE_SCOPES.some(item => item.id === scope)); } catch { status = "reconnect"; }
      const links = await SearchConsoleLink.find({ connectionId: connection._id }).lean();
      const projects = await Project.find({ _id: { $in: [...links.map(link => link._id), connection._id] }, status: { $ne: "deleted" } }).select("aiProjectId name userId sharedWith visibility workspaceId").lean();
      const visibleProjects = [];
      for (const item of projects) if ((await checkProjectAccess(item, userId)).hasAccess) visibleProjects.push({ id: String(item._id), name: item.name || "Untitled project", current: String(item._id) === String(project?._id) });
      return { id: connection._id, name: connection.name || "Google Search Console", ownerId: connection.ownerId!,
        ownerName: identities.find(item => item.userId === connection.ownerId)?.name || "Connection owner", mine: connection.ownerId === userId,
        scopes, selectedScopes: connection.selectedScopes?.length ? [...new Set(connection.selectedScopes.map(normalizeGoogleScope))] : scopes, status,
        sharing: connection.shareWorkspace ? "workspace" as const : connection.sharedWith?.length ? "people" as const : "private" as const,
        sharedWith: identities.filter(item => connection.sharedWith?.includes(item.userId)), approval: connection.approval || "ask", enabled: connection.enabled !== false, projects: visibleProjects };
    })) };
}

export async function updateConnection(project: IProjectMetadata, userId: string, id: string, input: Record<string, unknown>) {
  await requireConnection(project, userId, id, true);
  await saveConnection(String(project.workspaceId), userId, id, input);
  return connectorState(project, userId);
}

async function requireWorkspaceConnection(workspaceId: string, userId: string, id: string) {
  await searchWorkspaceAccess(workspaceId, userId, true);
  if (!objectId(id) || !await SearchConsoleConnection.exists({ _id: id, workspaceId, ownerId: userId })) throw deny();
}

export async function updateWorkspaceConnection(workspaceId: string, userId: string, id: string, input: Record<string, unknown>) {
  await requireWorkspaceConnection(workspaceId, userId, id);
  await saveConnection(workspaceId, userId, id, input);
  return workspaceConnectorState(workspaceId, userId);
}

async function saveConnection(workspaceId: string, userId: string, id: string, input: Record<string, unknown>) {
  if (!input || Object.keys(input).some(key => !["name", "approval", "enabled", "scopes", "sharing", "sharedWith"].includes(key))) throw invalid();
  const change: Record<string, unknown> = {};
  if (input.name !== undefined) {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 || /[\x00-\x1f]/.test(input.name)) throw invalid();
    change.name = input.name.trim();
  }
  if (input.approval !== undefined) { if (input.approval !== "ask" && input.approval !== "allow") throw invalid(); change.approval = input.approval; }
  if (input.enabled !== undefined) { if (typeof input.enabled !== "boolean") throw invalid(); change.enabled = input.enabled; }
  if (input.scopes !== undefined) {
    if (!Array.isArray(input.scopes) || !input.scopes.includes(GOOGLE_SCOPES[0].id) || input.scopes.some(value => typeof value !== 'string' || !GOOGLE_SCOPES.some(item => item.id === normalizeGoogleScope(value)))) throw invalid();
    change.selectedScopes = [...new Set(input.scopes.map(normalizeGoogleScope))];
  }
  if (input.sharing !== undefined) {
    if (!["private", "people", "workspace"].includes(String(input.sharing))) throw invalid();
    const ids = input.sharing === "people" ? input.sharedWith : [];
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== "string" || id.length > 200)) throw invalid();
    const valid = await WorkspaceMember.find({ workspaceId, userId: { $in: ids } }).select("userId").lean();
    if (ids.some(id => !valid.some(member => member.userId === id))) throw invalid();
    change.shareWorkspace = input.sharing === "workspace";
    change.sharedWith = [...new Set(ids.filter(id => id !== userId))];
  }
  await SearchConsoleConnection.updateOne({ _id: id, workspaceId, ownerId: userId }, { $set: change });
}

export async function setSearchConsoleLink(project: IProjectMetadata, userId: string, id: string, session?: ClientSession) {
  const connection = await requireConnection(project, userId, id);
  await requireProjectOwnerAudience(String(project.workspaceId), project.userId, connection.ownerId, connection, session);
  const site = publicSeoUrl(project);
  if (connection.enabled === false) throw new AppDatabaseError("Enable this connection first.", "CONNECTOR_DISABLED", 409);
  await SearchConsoleLink.updateOne({ _id: String(project._id) }, {
    $set: { connectionId: id, ...(site ? { site } : {}) },
    $unset: { verificationToken: "", ...(!site ? { site: "" } : {}) },
  }, { upsert: true, session });
}

export async function linkConnection(project: IProjectMetadata, userId: string, id: string) {
  if (!publicSeoUrl(project)) throw new AppDatabaseError("Publish this project before linking Search Console in settings.", "CONNECTOR_PUBLISH_REQUIRED", 409);
  await setSearchConsoleLink(project, userId, id);
  return connectorState(project, userId);
}

export async function deleteConnection(project: IProjectMetadata, userId: string, id: string) {
  await requireConnection(project, userId, id, true);
  return removeConnection(String(project.workspaceId), userId, id);
}

export async function deleteWorkspaceConnection(workspaceId: string, userId: string, id: string) {
  await requireWorkspaceConnection(workspaceId, userId, id);
  return removeConnection(workspaceId, userId, id);
}

async function removeConnection(workspaceId: string, userId: string, id: string) {
  const removed = await SearchConsoleConnection.deleteOne({ _id: id, workspaceId, ownerId: userId });
  if (!removed.deletedCount) throw deny();
  await SearchConsoleLink.deleteMany({ connectionId: id });
  await ConnectorApproval.deleteMany({ connectionId: id });
  return { ok: true };
}

export const gatewayOperations: Record<GatewayOperation, { method: "GET" | "POST" | "PUT"; path: string; description: string; scopes: string[]; write: boolean }> = {
  sites: { method: "GET", path: "/webmasters/v3/sites", description: "Check the published site's property access, or list verified properties before the project is published.", scopes: [GOOGLE_SCOPES[0].id], write: false },
  search: { method: "POST", path: "/webmasters/v3/sites/{site}/searchAnalytics/query", description: "Read search performance for this published website.", scopes: [GOOGLE_SCOPES[0].id], write: false },
  inspect_url: { method: "POST", path: "/v1/urlInspection/index:inspect", description: "Inspect Google’s recorded index status and last crawl for a published page.", scopes: [GOOGLE_SCOPES[0].id], write: false },
  sitemaps: { method: "GET", path: "/webmasters/v3/sites/{site}/sitemaps", description: "Inspect sitemaps for this published website.", scopes: [GOOGLE_SCOPES[0].id], write: false },
  verification_token: { method: "POST", path: "/siteVerification/v1/token", description: "Get a verification tag for this published website.", scopes: [GOOGLE_SCOPES[2].id], write: false },
  verify: { method: "POST", path: "/siteVerification/v1/webResource?verificationMethod=META", description: "Verify ownership and register this published website with Google.", scopes: [GOOGLE_SCOPES[1].id, GOOGLE_SCOPES[2].id], write: true },
  submit_sitemap: { method: "PUT", path: "/webmasters/v3/sites/{site}/sitemaps/{sitemap}", description: "Submit the published sitemap to Google Search Console.", scopes: [GOOGLE_SCOPES[1].id], write: true },
};

export function missingScopes(granted: string[], required: string[]) {
  return required.filter(scope => !granted.includes(scope) && !(scope === GOOGLE_SCOPES[0].id && granted.includes(GOOGLE_SCOPES[1].id)));
}

export function gatewayDetail(operation: GatewayOperation, site: string, connection: { _id: string; name?: string }) {
  const spec = gatewayOperations[operation];
  return { kind: "connector" as const, text: spec.description, connector: "Google Search Console", connectionId: connection._id,
    connectionName: connection.name || "Google Search Console", method: spec.method,
    path: spec.path.replace("{site}", encodeURIComponent(site)).replace("{sitemap}", encodeURIComponent(site + "sitemap.xml")),
    ...(operation === "verification_token" || operation === "verify" ? { body: { site: { type: "SITE", identifier: site }, ...(operation === "verification_token" ? { verificationMethod: "META" } : {}) } } : {}) };
}

async function execute(project: IProjectMetadata, operation: GatewayOperation, query?: ConnectorSearchQuery, inspectionUrl?: string) {
  if (operation === "sites" || operation === "sitemaps" || operation === "search" || operation === "inspect_url") return searchConsoleRead(project, operation, query, inspectionUrl);
  return searchConsoleSetup(project, operation === "verification_token" ? "prepare" : operation === "submit_sitemap" ? "sitemap" : "verify");
}

export async function gatewayCall(project: IProjectMetadata, userId: string, id: string, operation: GatewayOperation, query?: ConnectorSearchQuery, inspectionUrl?: string) {
  if (useSearchConsoleBroker()) return searchConsoleBroker('gateway', { projectId: String(project._id), userId, connectionId: id, operation, query, inspectionUrl });
  if (!Object.hasOwn(gatewayOperations, operation)) throw invalid();
  const connection = await requireConnection(project, userId, id);
  if (connection.enabled === false) throw new AppDatabaseError("This connection is disabled. Enable it in connector settings.", "CONNECTOR_DISABLED", 409);
  const linked = await getConnection(project);
  const site = publicSeoUrl(project);
  if (linked?._id !== id) throw new AppDatabaseError("Link this connection to the project first.", "CONNECTOR_LINK_REQUIRED", 409);
  if (!site && operation !== "sites") throw new AppDatabaseError("Publish this project before using site-specific Search Console tools.", "CONNECTOR_PUBLISH_REQUIRED", 409);
  const detail = gatewayDetail(operation, site || "", connection), spec = gatewayOperations[operation];
  const constraints = site ? searchConsoleSiteConstraints(site) : undefined;
  if (spec.write && constraints && !constraints.canVerify) return { success: false, error: constraints.instructions, timeline: { ...detail, outcome: constraints.instructions } };
  if (query !== undefined && operation !== "search") throw invalid();
  if (inspectionUrl !== undefined && operation !== "inspect_url") throw invalid();
  if (site && operation === "search") Object.assign(detail, { body: searchConsoleQuery(site, query) });
  if (site && operation === "inspect_url") Object.assign(detail, { body: { inspectionUrl: searchConsoleInspectionUrl(site, inspectionUrl) } });
  let granted: string[] = [];
  try { granted = (await tokens(connection)).scopes; } catch { /* A reconnect card handles expired grants. */ }
  const missing = missingScopes(granted, spec.scopes);
  const kind = missing.length ? "reconnect" : spec.write && connection.approval !== "allow" ? "approval" : undefined;
  if (kind) {
    const match = { projectId: String(project._id), userId, connectionId: id, site: site || "account", connectedAt: connection.connectedAt, operation, kind: kind as "approval" | "reconnect", status: "pending" };
    const pending = await ConnectorApproval.findOne({ ...match, expiresAt: { $gt: new Date() } }) || await ConnectorApproval.create({ ...match, scopes: missing, expiresAt: new Date(Date.now() + 30 * 60_000) });
    const connectorRequest: ConnectorRequest = { id: String(pending._id), kind, connectionId: id, name: connection.name || "Google Search Console", scopes: missing,
      description: spec.description, method: detail.method, path: detail.path };
    return { success: false, status: "awaiting_user", connectorRequest, timeline: { ...detail, outcome: kind === "reconnect" ? "Additional Google permissions required." : "Waiting for approval." },
      instructions: "Stop here. The user has a connection card. Do not retry, bypass the gateway, or claim completion. Explain the pending step and wait for the user to reconnect or approve." };
  }
  try {
    const result = await execute(project, operation, query, inspectionUrl);
    if (site && result && "property" in result && typeof result.property === "string") detail.path = detail.path.replace(encodeURIComponent(site), encodeURIComponent(result.property));
    return { success: true, result, timeline: { ...detail, outcome: "Completed" } };
  } catch (error) {
    const message = error instanceof AppDatabaseError ? error.message : "Google could not complete the request. Retry later.";
    return { success: false, error: message, timeline: { ...detail, outcome: message } };
  }
}

export async function decideConnectorRequest(project: IProjectMetadata, userId: string, id: string, decision?: "approve" | "skip") {
  if (useSearchConsoleBroker()) return searchConsoleBroker('decision', { projectId: String(project._id), userId, id, decision });
  if (!objectId(id)) throw invalid();
  const pending = await ConnectorApproval.findOne({ _id: id, projectId: String(project._id), userId }).lean();
  if (!pending) throw deny();
  const connection = await requireConnection(project, userId, pending.connectionId);
  if (!decision) return { status: pending.expiresAt.getTime() < Date.now() && pending.status === "pending" ? "expired" : pending.status, result: pending.result };
  if (pending.status !== "pending" || pending.expiresAt.getTime() < Date.now()) throw new AppDatabaseError("This request has already been handled or expired.", "CONNECTOR_REQUEST_EXPIRED", 409);
  if (decision === "skip") {
    await ConnectorApproval.updateOne({ _id: id, status: "pending" }, { $set: { status: "skipped" } });
    return { status: "skipped" };
  }
  if (pending.kind !== "approval" || pending.site !== publicSeoUrl(project) || connection.connectedAt.getTime() !== pending.connectedAt.getTime() || (await getConnection(project))?._id !== connection._id) throw new AppDatabaseError("The connection or published website changed. Ask the agent to check setup again.", "CONNECTOR_REQUEST_STALE", 409);
  const operation = pending.operation as GatewayOperation;
  if (!Object.hasOwn(gatewayOperations, operation) || missingScopes((await tokens(connection)).scopes, gatewayOperations[operation].scopes).length) throw deny();
  const claimed = await ConnectorApproval.updateOne({ _id: id, status: "pending" }, { $set: { status: "running" } });
  if (!claimed.modifiedCount) throw new AppDatabaseError("This request is already being handled.", "CONNECTOR_REQUEST_CLAIMED", 409);
  try {
    const result = await execute(project, operation);
    await ConnectorApproval.updateOne({ _id: id }, { $set: { status: "completed", result } });
    return { status: "completed", result };
  } catch (error) {
    const message = error instanceof AppDatabaseError ? error.message : "Google could not complete this request.";
    await ConnectorApproval.updateOne({ _id: id }, { $set: { status: "failed", result: { error: message } } });
    throw new AppDatabaseError(message, "CONNECTOR_REQUEST_FAILED", 409);
  }
}
