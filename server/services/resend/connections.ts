import mongoose, { type ClientSession } from "mongoose";
import Project from "../../models/ProjectMetadata.mongoose.js";
import { checkProjectAccess } from "../../utils/workspaceUtils.js";
import { AppDatabaseError } from "../app-database/config.js";
import WorkspaceMember from "../../models/WorkspaceMember.mongoose.js";
import { Profile } from "../../models/Profile.mongoose.js";
import { requireProjectOwnerAudience } from '../connectionSharing.js';
import { canCreateConnection } from '../connectorAdministration.js';
import { ResendAccount, ResendLink } from "../../models/Resend.mongoose.js";
import type { ResendState, ResendConnection } from "../../../src/lib/builder/resend.js";

export const invalid = (message: string) => new AppDatabaseError(message, "RESEND_INPUT", 400);
export const denied = () =>
  new AppDatabaseError("This Resend connection is unavailable.", "RESEND_FORBIDDEN", 403);
export async function requireMember(workspaceId: string, userId: string) {
  if (
    !userId ||
    !mongoose.isObjectIdOrHexString(workspaceId) ||
    !(await WorkspaceMember.exists({ workspaceId, userId }))
  )
    throw denied();
}
export function visible(workspaceId: string, userId: string) {
  return { workspaceId, $or: [{ ownerId: userId }, { shareWorkspace: true }, { sharedWith: userId }] };
}
export async function resendInventory(workspaceId: string, userId: string, projectId: string) {
  await requireMember(workspaceId, userId);
  const [accounts, link] = await Promise.all([
    ResendAccount.find(visible(workspaceId, userId)).select("name scope method reconnect").lean(),
    ResendLink.findOne({ _id: projectId, workspaceId }).select("accountId").lean(),
  ]);
  const connections = accounts.map((account) => ({
    id: String(account._id),
    name: account.name,
    scope: account.scope,
    method: account.method,
    reconnect: Boolean(account.reconnect),
    connector: "resend" as const,
  }));
  return { connections, currentId: connections.find((account) => account.id === link?.accountId)?.id };
}
export async function resendState(
  workspaceId: string,
  userId: string,
  projectId?: string,
  canLink = false,
): Promise<ResendState> {
  await requireMember(workspaceId, userId);
  const [accounts, members, link] = await Promise.all([
    ResendAccount.find(visible(workspaceId, userId)).sort({ createdAt: 1 }).lean(),
    WorkspaceMember.find({ workspaceId }).select("userId role").lean(),
    projectId ? ResendLink.findOne({ _id: projectId, workspaceId }).lean() : undefined,
  ]);
  const profiles = await Profile.find({
    auth0Id: { $in: members.map((member) => member.userId) },
    deletedAt: null,
  })
    .select("auth0Id name email")
    .lean();
  const label = (id: string) => {
    const profile = profiles.find((item) => item.auth0Id === id);
    return profile?.name || profile?.email || "Workspace member";
  };
  const links = await ResendLink.find({
    workspaceId,
    accountId: { $in: accounts.map((item) => String(item._id)) },
  }).lean();
  const candidates = await Project.find({
    _id: { $in: links.map((item) => item._id) },
    workspaceId,
    status: { $ne: "deleted" },
  })
    .select("name workspaceId userId creatorId visibility sharedWith")
    .lean();
  const projects: ResendConnection["projects"] = [];
  for (const item of candidates) {
    const access = await checkProjectAccess(item, userId);
    if (access.hasAccess)
      projects.push({
        id: String(item._id),
        name: item.name || "Untitled project",
        creator: label(item.creatorId || item.userId),
        canUnlink: access.role === "owner" || access.role === "admin",
      });
  }
  return {
    defaultName: label(userId) + "'s Resend",
    workspaceId,
    canAdminister: members.some(member => member.userId === userId && ['owner', 'admin'].includes(member.role)),
    canCreate: await canCreateConnection(workspaceId, userId, 'resend'),
    canLink,
    members: members
      .filter((member) => member.userId !== userId)
      .map((member) => ({ id: member.userId, name: label(member.userId), email: profiles.find(p => p.auth0Id === member.userId)?.email || '' })),
    currentId: accounts.some((item) => String(item._id) === link?.accountId) ? link?.accountId : undefined,
    connections: accounts.map((item) => ({
      id: String(item._id),
      name: item.name,
      owner: label(item.ownerId),
      sharedWith: item.ownerId === userId ? item.sharedWith : [],
      projects: projects.filter((p) =>
        links.some((link) => link._id === p.id && link.accountId === String(item._id)),
      ),
      mine: item.ownerId === userId,
      method: item.method as "key" | "oauth",
      scope: item.scope,
      reconnect: !!item.reconnect,
      sharing: item.shareWorkspace ? "workspace" : item.sharedWith.length ? "people" : "private",
    })),
  };
}
export async function linkResend(
  projectId: string,
  workspaceId: string,
  userId: string,
  id: string,
  session?: ClientSession,
) {
  await requireMember(workspaceId, userId);
  if (!mongoose.isObjectIdOrHexString(id)) throw denied();
  const account = await ResendAccount.findOne({ _id: id, ...visible(workspaceId, userId), reconnect: { $ne: true } }).select('ownerId sharedWith shareWorkspace').session(session ?? null).lean();
  const project = await Project.findOne({ _id: projectId, workspaceId }).select('userId').session(session ?? null).lean();
  if (!account || !project) throw denied();
  await requireProjectOwnerAudience(workspaceId, project.userId, account.ownerId, account, session);
  await ResendLink.updateOne(
    { _id: projectId, workspaceId },
    { $set: { accountId: id, linkedBy: userId } },
    { upsert: true, session },
  );
}
export async function connectionDetails(workspaceId: string, userId: string, input: Record<string, unknown>) {
  await requireMember(workspaceId, userId);
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 80)
    throw invalid("Enter a connection name of up to 80 characters.");
  const sharedWith = input.sharedWith ?? [];
  if (
    !Array.isArray(sharedWith) ||
    sharedWith.length > 100 ||
    sharedWith.some((id) => typeof id !== "string") ||
    (await WorkspaceMember.countDocuments({ workspaceId, userId: { $in: sharedWith } })) !== sharedWith.length
  )
    throw invalid("Choose people in this workspace.");
  return {
    workspaceId,
    ownerId: userId,
    name: input.name.trim(),
    sharedWith: sharedWith as string[],
    shareWorkspace: input.shareWorkspace === true,
  };
}
