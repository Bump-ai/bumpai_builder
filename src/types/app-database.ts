/** Public metadata only. Database roles, passwords and auth credentials never cross this boundary. */
export type AppDatabaseAccess = "private" | "member_read" | "public_read";
export type AppDatabaseColumnType =
  | "text"
  | "number"
  | "integer"
  | "decimal"
  | "boolean"
  | "uuid"
  | "timestamp"
  | "json";
export type AppDatabaseCommand = "select" | "insert" | "update" | "delete";
export type AppDatabaseScalar = string | number | boolean | null;
export type AppDatabasePolicy =
  | { op: "owner" | "member" | "public" | "deny" }
  | { op: "all" | "any"; rules: AppDatabasePolicy[] }
  | {
      op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "in";
      column: string;
      value: AppDatabaseScalar | AppDatabaseScalar[] | { claim: "uid" };
    }
  | {
      op: "exists";
      table: string;
      matches: Array<
        | { column: string; source: "row"; field: string }
        | { column: string; source: "uid" }
        | { column: string; value: AppDatabaseScalar | AppDatabaseScalar[] }
      >;
    };
export interface AppDatabaseRules {
  select?: AppDatabasePolicy;
  insert?: AppDatabasePolicy;
  update?: { using: AppDatabasePolicy; check: AppDatabasePolicy };
  delete?: AppDatabasePolicy;
}
export interface AppDatabaseIndexInput {
  name: string;
  columns: string[];
  unique?: boolean;
}
export interface AppDatabaseColumnInput {
  name: string;
  type: AppDatabaseColumnType;
  nullable: boolean;
  default?: AppDatabaseScalar | { generated: "now" };
  allowedValues?: AppDatabaseScalar[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  onUpdate?: "now";
  accountReference?: true | { onDelete: "restrict" | "set_null" };
  references?: {
    table: string;
    column: "id";
    onDelete?: "restrict" | "cascade";
    scope?: "same_owner" | "shared" | "reference";
  };
}
export interface AppDatabaseTableInput {
  name: string;
  access: AppDatabaseAccess;
  columns: AppDatabaseColumnInput[];
  permissions?: AppDatabaseCommand[];
  indexes?: AppDatabaseIndexInput[];
  viewOf?: string;
  allowGuests?: boolean;
  rules?: AppDatabaseRules;
  writable?: { insert: string[]; update: string[] };
}
export interface AppDatabaseColumn {
  name: string;
  type: string;
  nullable: boolean;
  generated: boolean;
  default?: AppDatabaseColumnInput["default"];
  allowedValues?: AppDatabaseScalar[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  onUpdate?: "now";
  accountReference?: AppDatabaseColumnInput["accountReference"];
  references?: AppDatabaseColumnInput["references"];
}
export interface AppDatabaseTable {
  name: string;
  access: AppDatabaseAccess;
  columns: AppDatabaseColumn[];
  policies: Array<{
    name: string;
    command: string;
    roles: string[];
    using: string | null;
    check: string | null;
  }>;
  verified: boolean;
  approximateRows: number;
  permissions?: AppDatabaseCommand[];
  indexes?: AppDatabaseIndexInput[];
  viewOf?: string;
  allowGuests?: boolean;
  rules?: AppDatabaseRules;
  writable?: { insert: string[]; update: string[] };
}
export interface AppDatabaseSchema {
  revision: number;
  tables: AppDatabaseTable[];
  accessReview?: {
    revision: number;
    purpose: string;
    expectations: AppDatabaseAccessExpectation[];
    context?: AppDatabaseAccessContext;
  };
}
export interface AppDatabaseAccessContext {
  audiences: {
    table: string;
    audience: "owner" | "related" | "members" | "public";
    reason: string;
  }[];
  stateChecks: {
    table: string;
    action: AppDatabaseCommand;
    actor: AppDatabaseAccessExpectation["actor"];
    allowedScenario: string;
    deniedScenario: string;
  }[];
}
export interface AppDatabaseAccessExpectation {
  table: string;
  actor: "owner" | "other_member" | "anonymous" | "guest_owner" | "guest_other";
  action: AppDatabaseCommand;
  allowed: boolean;
  scenario?: string;
}
export interface AppDatabaseState {
  configured: boolean;
  status:
    | "not_created"
    | "provisioning"
    | "ready"
    | "paused"
    | "failed"
    | "removed"
    | "removing"
    | "purging";
  canManage: boolean;
  canExportAccounts?: boolean;
  canManageSecrets?: boolean;
  recoverUntil?: string;
  purgedAt?: string;
  revision: number;
  region: string;
  version?: string;
  sizeBytes?: number;
  message?: string;
  policyWarning?: {
    kind: "rls";
    status: "needs_review";
    revision: number;
    issues: string[];
    recommendation: string;
  };
}
export interface AppDatabaseQueryResult {
  rows: Record<string, unknown>[];
  columns: string[];
  rowCount: number;
  truncated: boolean;
}
