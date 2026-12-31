/** Public Supabase integration state. Management credentials never cross this boundary. */
export interface SupabaseConnection {
  projectRef: string;
  projectName: string;
  organizationName: string;
  projectUrl: string;
  dashboardUrl: string;
  connectedAt: string;
}

export interface SupabaseAuthConfiguration {
  emailEnabled: boolean;
  signupEnabled: boolean;
  emailConfirmationRequired: boolean;
  emailDeliveryConfigured: boolean;
  /** True when Bump itself sends this app's confirmation and recovery email. */
  emailDeliveryManaged?: boolean;
  redirectUrls: string[];
}

export interface SupabaseProjectState {
  workspaceEnabled?: boolean;
  nativeDatabase?: boolean;
  oauthConfigured: boolean;
  canManage: boolean;
  /** Workspace OAuth grants require a workspace owner or admin. */
  canAuthorizeAccount?: boolean;
  accountConnected: boolean;
  connection: SupabaseConnection | null;
  auth: SupabaseAuthConfiguration | null;
  appAuth: { status: 'not_installed' | 'installed' | 'needs_rebuild' | 'unknown'; inviteReady?: boolean };
  canConfigureAuth: boolean;
  authSettingsNote?: string;
  userManagement: { available: boolean; canInvite: boolean; inviteUnavailableReason?: string };
  status: "disconnected" | "connected" | "reauthorize" | "unavailable";
  previewUrl: string | null;
  /** Only provided when a real local Supabase Auth service is available. */
  localAvailable?: boolean;
}

export type SupabaseAuthSettingsPatch = Partial<Pick<SupabaseAuthConfiguration,
  'emailEnabled' | 'signupEnabled' | 'emailConfirmationRequired'>>;

export interface SupabaseAppUser {
  id: string;
  email: string | null;
  createdAt: string | null;
  lastSignInAt: string | null;
  emailConfirmedAt: string | null;
  bannedUntil: string | null;
}

export interface SupabaseAppUsersResponse {
  users: SupabaseAppUser[];
  page: number;
  hasMore: boolean;
}

export interface SupabaseProjectOption {
  id: string;
  name: string;
  organizationId: string;
  organizationName: string;
  region: string;
  status: string;
}

export interface SupabaseProjectsResponse {
  projects: SupabaseProjectOption[];
  organizations: Array<{ id: string; name: string }>;
}
