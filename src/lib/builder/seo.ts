export type SeoImpact = "high" | "medium" | "low" | "pass" | "skipped";
export type SeoCheck = "indexing" | "rendering" | "structure" | "metadata" | "sitemap" | "social" | "acquisition" | "structuredData" | "robots" | "basics" | "ai" | "google";

export interface SeoFinding {
  id: SeoCheck;
  impact: SeoImpact;
  title: string;
  description: string;
  paths?: string[];
}

export interface SeoReview {
  eligible: boolean;
  status: "new" | "scanning" | "complete" | "failed";
  stale: boolean;
  scannedAt?: string;
  findings: SeoFinding[];
  ignored: SeoCheck[];
  pendingVerification: SeoCheck[];
  preview?: { title: string; description: string; image?: string; url?: string };
  partial: boolean;
}

export interface GoogleSearchRow {
  label: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GoogleSearchReport {
  status: "unavailable" | "disconnected" | "unverified" | "connected" | "reconnect";
  canManage: boolean;
  property?: string;
  canManageSite?: boolean;
  verificationPending?: boolean;
  rows?: GoogleSearchRow[];
  totals?: Omit<GoogleSearchRow, "label">;
}
