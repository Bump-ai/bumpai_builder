export interface ResendConnection {
  id: string;
  name: string;
  mine: boolean;
  owner: string;
  sharedWith: string[];
  projects: { id: string; name: string; creator: string; canUnlink: boolean }[];
  sharing: "private" | "people" | "workspace";
  method: "key" | "oauth";
  scope: string;
  reconnect: boolean;
}
export interface ResendState {
  connections: ResendConnection[];
  members: { id: string; name: string; email?: string }[];
  currentId?: string;
  canCreate?: boolean;
  canAdminister?: boolean;
  workspaceId?: string;
  canLink: boolean;
  defaultName: string;
}
export const resendChanged = "bump:resend-connector-changed";
export interface ResendActivityRow {
  id: string;
  accountId: string;
  name: string;
  source: "App" | "Chat" | "Setup";
  operation: string;
  outcome: "Succeeded" | "Failed" | "Cancelled";
  duration?: number;
  at: string;
}
export const resendBase = (id: string, project = false) =>
  "/api/" + (project ? "projects/" : "workspaces/") + encodeURIComponent(id) + "/resend";
