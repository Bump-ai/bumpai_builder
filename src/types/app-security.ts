export type ScanSeverity = "critical" | "warning" | "info";
export interface SecurityRepairSelection {
  kind: "findings" | "verification" | "dependencies";
  scanId: string;
  findings?: string[];
}
export type ScanCategory =
  | "authorization"
  | "sensitive_data"
  | "secrets"
  | "authentication"
  | "input"
  | "database"
  | "functional"
  | "coverage";
export interface SecurityFinding {
  id: string;
  severity: ScanSeverity;
  category: ScanCategory;
  title: string;
  impact: string;
  evidence: string;
  recommendation: string;
  path?: string;
  line?: number;
  table?: string;
  confidence: "confirmed" | "review";
}
export interface SecurityScanStage {
  id: string;
  label: string;
  status: "passed" | "findings" | "not_run" | "not_applicable" | "failed";
  detail: string;
}
export interface SecurityScanVersion {
  checkpointId: string | null;
  generation: string;
  schemaRevision: number | null;
  policyHash: string | null;
  catalogHash?: string | null;
  backendEpoch: number | null;
  authRevision?: number | null;
  functions: Array<{ name: string; version: string }>;
}
export interface AppSecurityScan {
  reviewer?: { modelId: string; modelName: string; provider: string };
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "interrupted";
  phase: string;
  createdAt: string;
  updatedAt: string;
  version: SecurityScanVersion;
  stale: boolean;
  result?: {
    sourceHash: string;
    filesReviewed: number;
    stages: SecurityScanStage[];
    findings: SecurityFinding[];
    limitations: string[];
    coverage: "complete" | "partial";
    model?: string;
  };
  error?: string;
}
export interface AppSecurityState {
  canManage: boolean;
  build: { succeeded: boolean; deepReviewSeparate: true };
  version: SecurityScanVersion;
  scans: AppSecurityScan[];
}
export interface DependencyIssue {
  id: string;
  title: string;
  severity: "critical" | "high" | "moderate" | "low" | "info";
  range: string;
  url?: string;
}
export interface ProjectDependency {
  name: string;
  version: string;
  scope: "runtime" | "development";
  direct: boolean;
  checked: boolean;
  issues: DependencyIssue[];
}
export interface DependencyAudit {
  id: string;
  status: "running" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  stale: boolean;
  error?: string;
  report?: {
    coverage: "complete" | "partial";
    packages: ProjectDependency[];
    limitations: string[];
    source: "npm-public-advisories";
  };
}
export interface DependencyAuditState {
  canManage: boolean;
  audit: DependencyAudit | null;
}
