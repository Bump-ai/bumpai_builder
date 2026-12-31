import WorkspaceSubscription from '../models/WorkspaceSubscription.mongoose.js';
import type { ClientSession } from 'mongoose';

export const PROJECT_VIEWER_PLAN_REQUIRED = 'Can view requires an active Solo or Team plan for this project’s workspace.';

export async function hasPaidWorkspacePlan(workspaceId?: string, session?: ClientSession): Promise<boolean> {
  if (!workspaceId) return false;
  const query = WorkspaceSubscription.exists({
    workspaceId,
    planId: { $in: ['solo', 'team'] },
    status: { $in: ['active', 'trialing'] },
  });
  return Boolean(await (session ? query.session(session) : query));
}

export const canAssignProjectViewer = hasPaidWorkspacePlan;

export async function assertTeamMembershipAvailable(workspaceId: string) {
  const subscription = await WorkspaceSubscription.findOne({ workspaceId });
  if (!subscription || subscription.planId !== 'team' || !['active', 'trialing'].includes(subscription.status)) {
    throw Object.assign(new Error('An active Team plan is required to add workspace members.'), { status: 403 });
  }
}

