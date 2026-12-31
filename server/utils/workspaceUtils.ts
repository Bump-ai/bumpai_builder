import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';

export interface AccessCheckResult {
  hasAccess: boolean;
  role: 'owner' | 'admin' | 'editor' | 'viewer' | 'none';
}

const rolePriority: Record<string, number> = {
  owner: 4,
  admin: 3,
  editor: 2,
  viewer: 1,
  none: 0
};

function highestRole(a: string, b: string): string {
  return (rolePriority[a] || 0) >= (rolePriority[b] || 0) ? a : b;
}

import { linkedConnectionsAllow } from '../services/connectionSharing.js';

export async function checkProjectAccess(project: any, userId: string): Promise<AccessCheckResult> {
  const access = await projectRoleAccess(project, userId);
  if (access.hasAccess && !await linkedConnectionsAllow(project, userId)) return { hasAccess: false, role: 'none' };
  return access;
}

export async function projectRoleAccess(project: any, userId: string): Promise<AccessCheckResult> {
  if (!project) {
    return { hasAccess: false, role: 'none' };
  }

  if (project.userId === userId) {
    return { hasAccess: true, role: 'owner' };
  }

  let role: string = 'none';
  const isInvitedOnly = project.visibility === 'invited';

  if (project.sharedWith && Array.isArray(project.sharedWith)) {
    const sharedEntry = project.sharedWith.find((s: any) => s.userId === userId);
    if (sharedEntry) {
      role = highestRole(role, sharedEntry.role);
    }
  }

  if (isInvitedOnly) {
    return { hasAccess: role !== 'none', role: role as AccessCheckResult['role'] };
  }

  if (project.workspaceId) {
    try {
      const membership = await WorkspaceMember.findOne({
        workspaceId: project.workspaceId,
        userId: userId
      }).lean();

      if (membership) {
        role = highestRole(role, membership.role);
      }
    } catch (err) {
      console.error('[WorkspaceUtils] Error checking workspace access:', err);
    }
  }

  return { hasAccess: role !== 'none', role: role as AccessCheckResult['role'] };
}
