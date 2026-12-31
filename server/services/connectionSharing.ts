import type { ClientSession } from 'mongoose';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import Project from '../models/ProjectMetadata.mongoose.js';
import type { QueryFilter } from 'mongoose';
import { ResendAccount, ResendLink } from '../models/Resend.mongoose.js';
import { GitHubAccount, GitHubApiLink } from '../models/GitHub.mongoose.js';
import { SearchConsoleConnection, SearchConsoleLink } from '../models/ProjectSearchConsole.mongoose.js';
import { AppDatabaseError } from './app-database/config.js';

export type Audience = { shareWorkspace?: boolean | null; sharedWith?: string[] | null };
export function grantsAccess(owner: string | null | undefined, audience: Audience, userId: string | undefined, member: boolean) {
  return Boolean(userId && member && (userId === owner || audience.shareWorkspace || audience.sharedWith?.includes(userId)));
}
export const sharingRestriction = 'This project uses a connection that must be shared with this workspace member.';
export async function validateAudience(workspaceId: string, owner: string, sharing: unknown = 'private', people: unknown = []) {
  if (!['private', 'people', 'workspace'].includes(String(sharing)))
    throw new AppDatabaseError('Choose a sharing option.', 'CONNECTOR_SHARING', 400);
  const ids = sharing === 'people' ? people : [];
  if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !id || id.length > 200))
    throw new AppDatabaseError('Choose members of this workspace.', 'CONNECTOR_SHARING', 400);
  const sharedWith = [...new Set<string>(ids.filter(id => id !== owner))];
  if (sharedWith.length && await WorkspaceMember.countDocuments({ workspaceId, userId: { $in: sharedWith } }) !== sharedWith.length)
    throw new AppDatabaseError('Choose members of this workspace.', 'CONNECTOR_SHARING', 400);
  return { sharedWith, shareWorkspace: sharing === 'workspace' };
}
export async function sharingMembers(workspaceId: string, owner: string) {
  const ids = await WorkspaceMember.distinct('userId', { workspaceId, userId: { $ne: owner } });
  const profiles = await Profile.find({ auth0Id: { $in: ids }, deletedAt: null }).select('auth0Id name email').lean();
  return ids.map(id => { const p = profiles.find(row => row.auth0Id === id); return { id, name: p?.name || p?.email || 'Workspace member', email: p?.email || '' }; });
}

export async function requireProjectOwnerAudience(workspaceId: string, projectOwner: string, owner: string | undefined | null, audience: Audience, session?: ClientSession) {
  const member = await WorkspaceMember.exists({ workspaceId, userId: projectOwner }).session(session ?? null);
  if (!grantsAccess(owner, audience, projectOwner, Boolean(member)))
    throw new AppDatabaseError('Share the connection with the project owner before linking it.', 'CONNECTION_PROJECT_OWNER', 403);
}
type ProjectScope = { _id?: unknown; workspaceId?: unknown; userId?: string };
async function deniedProjects(projects: ProjectScope[], userId?: string) {
  const scope = new Map(projects.filter(p => p._id && p.workspaceId).map(p => [String(p._id), p]));
  const ids = [...scope.keys()];
  const denied = new Set<string>();
  if (!ids.length) return denied;
  const fields = 'ownerId userId workspaceId shareWorkspace sharedWith';
  const [resend, github, google, legacy] = await Promise.all([
    ResendLink.find({ _id: { $in: ids } }).select('accountId workspaceId').lean(),
    GitHubApiLink.find({ projectId: { $in: ids } }).select('projectId accountId workspaceId').lean(),
    SearchConsoleLink.find({ _id: { $in: ids } }).select('connectionId').lean(),
    SearchConsoleConnection.find({ _id: { $in: ids }, workspaceId: { $exists: false } }).select('_id').lean(),
  ]);
  if (!resend.length && !github.length && !google.length && !legacy.length) return denied;
  const [emailAccounts, gitAccounts, searchAccounts, membership] = await Promise.all([
    resend.length ? ResendAccount.find({ _id: { $in: resend.map(r => r.accountId) } }).select(fields).lean() : [],
    github.length ? GitHubAccount.find({ kind: 'api', _id: { $in: github.map(r => r.accountId) } }).select(fields).lean() : [],
    google.length ? SearchConsoleConnection.find({ _id: { $in: google.map(r => r.connectionId) } }).select(fields).lean() : [],
    userId ? WorkspaceMember.distinct('workspaceId', { userId, workspaceId: { $in: [...new Set(projects.map(p => String(p.workspaceId)))] } }) : [],
  ]);
  const memberOf = new Set(membership.map(String));
  const emails = new Map(emailAccounts.map(a => [String(a._id), a]));
  const gits = new Map(gitAccounts.map(a => [String(a._id), a]));
  const searches = new Map(searchAccounts.map(a => [a._id, a]));
  function check(id: string, account?: Audience & { workspaceId?: string | null; ownerId?: string | null; userId?: string | null }) {
    const workspace = String(scope.get(id)?.workspaceId);
    if (!account || account.workspaceId !== workspace || !grantsAccess(account.ownerId || account.userId, account, userId, memberOf.has(workspace))) denied.add(id);
  }
  for (const row of resend) check(String(row._id), emails.get(String(row.accountId)));
  for (const row of github) check(row.projectId, gits.get(row.accountId));
  for (const row of google) check(row._id, searches.get(row.connectionId || ''));
  const migrated = new Set(google.map(r => r._id));
  for (const row of legacy) {
    if (!migrated.has(row._id)) check(row._id, { ownerId: scope.get(row._id)?.userId, workspaceId: String(scope.get(row._id)?.workspaceId) });
  }
  return denied;
}
export async function linkedConnectionsAllow(project: ProjectScope, userId?: string) {
  return !(await deniedProjects([project], userId)).size;
}
export async function restrictProjectList(query: QueryFilter<Record<string, unknown>>, userId: string) {
  const candidates = Project.find(query).select('_id workspaceId userId').lean().cursor();
  const excluded = [];
  let batch: ProjectScope[] = [];
  for await (const project of candidates) {
    batch.push(project);
    if (batch.length === 500) { excluded.push(...await deniedProjects(batch, userId)); batch = []; }
  }
  excluded.push(...await deniedProjects(batch, userId));
  if (excluded.length) query.$and = [...(query.$and || []), { _id: { $nin: excluded } }];
}
