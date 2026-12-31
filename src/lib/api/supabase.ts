import type { SupabaseProjectState, SupabaseProjectsResponse, SupabaseAuthSettingsPatch, SupabaseAppUser, SupabaseAppUsersResponse } from "@/types/supabase";
import { apiClient } from "./client";

const projectPath = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/supabase`;
const pendingStates = new Map<string, Promise<SupabaseProjectState>>();

export interface WorkspaceConnectors {
  name: string;
  canManage: boolean;
  hasPaidPlan: boolean;
  supabaseEnabled: boolean;
  supabaseLinked: boolean;
}

const workspacePath = (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/connectors`;
export const getWorkspaceConnectors = (workspaceId: string) => apiClient.get<WorkspaceConnectors>(workspacePath(workspaceId));
export const setWorkspaceSupabaseEnabled = (workspaceId: string, supabaseEnabled: boolean) =>
  apiClient.patch<WorkspaceConnectors>(workspacePath(workspaceId), { supabaseEnabled });

const workspaceSupabasePath = (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/supabase`;
export const getWorkspaceSupabaseOrganizations = (workspaceId: string) => apiClient.get<{
  oauthConfigured: boolean; organizations: SupabaseProjectsResponse['organizations'];
}>(`${workspaceSupabasePath(workspaceId)}/organizations`);
export const listWorkspaceSupabaseProjects = (workspaceId: string) =>
  apiClient.get<SupabaseProjectsResponse>(`${workspaceSupabasePath(workspaceId)}/projects`);
export const authorizeWorkspaceSupabase = (workspaceId: string, popup: boolean) =>
  apiClient.post<{ authorizationUrl: string; resultId?: string }>(`${workspaceSupabasePath(workspaceId)}/authorize`, { popup });

export function getSupabaseState(projectId: string): Promise<SupabaseProjectState> {
  const pending = pendingStates.get(projectId);
  if (pending) return pending;
  const request = apiClient.get<SupabaseProjectState>(projectPath(projectId)).finally(() => {
    if (pendingStates.get(projectId) === request) pendingStates.delete(projectId);
  });
  pendingStates.set(projectId, request);
  return request;
}

/** Share overlapping panel reads, but never reuse a read across a settings change. */
async function changeState(projectId: string, change: () => Promise<SupabaseProjectState>): Promise<SupabaseProjectState> {
  pendingStates.delete(projectId);
  try { return await change(); }
  finally { pendingStates.delete(projectId); }
}

export function authorizeSupabase(projectId: string, popup = false): Promise<{ authorizationUrl: string; resultId?: string }> {
  return apiClient.post(`${projectPath(projectId)}/authorize`, { popup });
}

export function listSupabaseProjects(projectId: string): Promise<SupabaseProjectsResponse> {
  return apiClient.get<SupabaseProjectsResponse>(`${projectPath(projectId)}/projects`);
}

export function connectSupabaseProject(projectId: string, projectRef: string): Promise<SupabaseProjectState> {
  return changeState(projectId, () => apiClient.post<SupabaseProjectState>(`${projectPath(projectId)}/connection`, { projectRef }));
}

export function disconnectSupabaseProject(projectId: string): Promise<SupabaseProjectState> {
  return changeState(projectId, () => apiClient.delete<SupabaseProjectState>(`${projectPath(projectId)}/connection`));
}

export function syncSupabaseRedirects(projectId: string): Promise<SupabaseProjectState> {
  return changeState(projectId, () => apiClient.post<SupabaseProjectState>(`${projectPath(projectId)}/redirects`));
}

export function connectLocalSupabase(projectId: string): Promise<SupabaseProjectState> {
  return changeState(projectId, () => apiClient.post<SupabaseProjectState>(`${projectPath(projectId)}/local-connection`));
}

const pendingLocalConnections = new Map<string, Promise<SupabaseProjectState>>();

/** Use the available local database without prompting or replacing an existing binding. */
export function ensureLocalSupabaseConnection(projectId: string, state: SupabaseProjectState): Promise<SupabaseProjectState> {
  if (state.nativeDatabase || state.connection || !state.localAvailable || !state.canManage) return Promise.resolve(state);
  const pending = pendingLocalConnections.get(projectId);
  if (pending) return pending;
  const request = connectLocalSupabase(projectId).finally(() => {
    if (pendingLocalConnections.get(projectId) === request) pendingLocalConnections.delete(projectId);
  });
  pendingLocalConnections.set(projectId, request);
  return request;
}

export function updateSupabaseAuthSettings(projectId: string, settings: SupabaseAuthSettingsPatch): Promise<SupabaseProjectState> {
  return changeState(projectId, () => apiClient.patch<SupabaseProjectState>(`${projectPath(projectId)}/auth-settings`, settings));
}

export function listSupabaseAppUsers(projectId: string, page = 1): Promise<SupabaseAppUsersResponse> {
  return apiClient.get(`${projectPath(projectId)}/users?page=${page}`);
}

export function getSupabaseSignupCounts(projectId: string, days: number): Promise<{ buckets: Array<{ date: string; count: number }> }> {
  return apiClient.get(`${projectPath(projectId)}/users/signups?days=${days}`);
}

export function inviteSupabaseAppUser(projectId: string, email: string): Promise<{ user: SupabaseAppUser }> {
  return apiClient.post(`${projectPath(projectId)}/users/invite`, { email });
}

export function setSupabaseAppUserAccess(projectId: string, userId: string, suspended: boolean): Promise<{ user: SupabaseAppUser }> {
  return apiClient.patch(`${projectPath(projectId)}/users/${encodeURIComponent(userId)}/access`, { suspended });
}
