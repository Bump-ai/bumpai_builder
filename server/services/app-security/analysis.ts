import { createHash } from "node:crypto";
import type { AppDatabaseSchema } from "../../../src/types/app-database.js";
import type {
  SecurityFinding,
  SecurityScanStage,
} from "../../../src/types/app-security.js";
export interface ReviewFile {
  path: string;
  content: string;
}
export const MAX_REVIEW_BYTES = 512 * 1024,
  MAX_REVIEW_FILES = 160,
  MAX_FINDINGS = 80;
export const hashSource = (files: ReviewFile[]) =>
  createHash("sha256")
    .update(
      JSON.stringify([...files].sort((a, b) => a.path.localeCompare(b.path))),
    )
    .digest("hex");
export function redactSecurityText(value: string) {
  return value
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[private key redacted]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sbp_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g,
      "[credential redacted]",
    )
    .replace(
      /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s"'`]+/gi,
      "[database URL redacted]",
    )
    .replace(
      /((?:["']?)[\w$-]*(?:password|api[_-]?key|secret|token|private[_-]?key|signing[_-]?key|authorization)[\w$-]*["']?\s*[:=]\s*)(["'`])([^"'`\r\n]+)\2/gi,
      (_match, prefix, quote) => `${prefix}${quote}[redacted]${quote}`,
    )
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}
export function finding(input: Omit<SecurityFinding, "id">): SecurityFinding {
  const id = createHash("sha256")
    .update(
      JSON.stringify([
        input.category,
        input.path,
        input.line,
        input.table,
        input.title,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
  return {
    ...input,
    id,
    title: redactSecurityText(input.title).slice(0, 180),
    impact: redactSecurityText(input.impact).slice(0, 1000),
    evidence: redactSecurityText(input.evidence).slice(0, 1000),
    recommendation: redactSecurityText(input.recommendation).slice(0, 1500),
  };
}
export function boundedReviewFiles(input: ReviewFile[]) {
  const files: ReviewFile[] = [],
    omitted: string[] = [];
  let bytes = 0;
  for (const f of [...input].sort((a, b) => a.path.localeCompare(b.path))) {
    if (
      !/^(?:src\/|functions\/|package(?:-lock)?\.json$|bump-ui-tests\.json$|bump-rls-tests\.json$)/.test(
        f.path,
      ) ||
      f.path.includes("..") ||
      /(?:^|\/)\.[^/]+|node_modules\//.test(f.path)
    )
      continue;
    if (
      files.length >= MAX_REVIEW_FILES ||
      bytes + Buffer.byteLength(f.content) > MAX_REVIEW_BYTES
    ) {
      omitted.push(f.path);
      continue;
    }
    bytes += Buffer.byteLength(f.content);
    files.push(f);
  }
  return { files, omitted };
}
export function inspectSecuritySource(files: ReviewFile[]) {
  const findings: SecurityFinding[] = [];
  for (const file of files) {
    // Maintained SDK code is platform infrastructure, not generated application authority.
    const maintained =
      /^src\/integrations\/(?:bump-database|bump-auth|bump-functions)\//.test(
        file.path,
      );
    const lines = file.content.split(/\r?\n/);
    lines.forEach((text, index) => {
      if (
        /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sbp_[A-Za-z0-9_-]{16,})\b|BEGIN [A-Z ]*PRIVATE KEY|(?:postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s"'`]*:[^\s"'`]+@/.test(
          text,
        )
      )
        findings.push(
          finding({
            severity: "critical",
            category: "secrets",
            title: "Credential material embedded in source",
            impact:
              "A credential may be exposed through source, a bundle or repository access.",
            evidence:
              "A credential-shaped literal was found; its value is deliberately omitted.",
            recommendation:
              "Remove it from source, rotate a real exposed credential and use owner-managed server Function secrets.",
            path: file.path,
            line: index + 1,
            confidence: "confirmed",
          }),
        );
      if (
        !maintained &&
        /\b(?:eval\s*\(|new\s+Function\s*\(|dangerouslySetInnerHTML\s*=|\.innerHTML\s*=)/.test(
          text,
        )
      )
        findings.push(
          finding({
            severity: "warning",
            category: "input",
            title: "Review dynamic code or HTML input boundary",
            impact:
              "Untrusted input reaching this sink can execute script or render unsafe HTML.",
            evidence:
              "A dynamic execution/HTML sink occurs on this line; input exploitability needs app-specific review.",
            recommendation:
              "Trace the input source and use structured rendering or a reviewed sanitizer. Do not treat static trusted markup as a confirmed exploit.",
            path: file.path,
            line: index + 1,
            confidence: "review",
          }),
        );
      if (
        !maintained &&
        /VITE_[A-Z_]*(?:SECRET|PRIVATE_KEY|SERVICE_ROLE|DATABASE_URL)/.test(
          text,
        )
      )
        findings.push(
          finding({
            severity: "critical",
            category: "secrets",
            title:
              "Sensitive configuration referenced as a public build variable",
            impact: "VITE variables are included in browser code.",
            evidence:
              "A secret/service/database variable uses the public VITE namespace; values are omitted.",
            recommendation:
              "Keep it in an isolated server Function and expose only an authorized narrow action.",
            path: file.path,
            line: index + 1,
            confidence: "review",
          }),
        );
    });
  }
  return findings.slice(0, MAX_FINDINGS);
}
export function inspectSecurityPolicies(
  schema: AppDatabaseSchema,
  missing: string[],
) {
  const findings: SecurityFinding[] = [];
  for (const table of schema.tables) {
    if (!table.verified)
      findings.push(
        finding({
          severity: "critical",
          category: "database",
          table: table.name,
          title: "Managed database/RLS integrity check failed",
          impact:
            "The effective catalog, roles or policies no longer match the managed definition.",
          evidence: `Catalog verification failed for ${table.name}.`,
          recommendation:
            "Inspect actual RLS/grants and restore the intended managed definition; never disable RLS.",
          confidence: "confirmed",
        }),
      );
    for (const action of ["insert", "update", "delete"] as const) {
      const rule =
        action === "update"
          ? table.rules?.update?.using
          : table.rules?.[action];
      if (
        (
          table.permissions || ["select", "insert", "update", "delete"]
        ).includes(action) &&
        rule?.op === "public"
      )
        findings.push(
          finding({
            severity: "warning",
            category: "authorization",
            table: table.name,
            title: `Review public ${action} authority`,
            impact:
              "Anonymous visitors may be able to change application records if other guards also permit it.",
            evidence: `The ${action} rule deliberately uses the public predicate.`,
            recommendation:
              "Confirm this is intended. Prefer authenticated ownership or explicit role/membership checks for ordinary app writes.",
            confidence: "review",
          }),
        );
    }
  }
  if (missing.length)
    findings.push(
      finding({
        severity: "info",
        category: "coverage",
        title: "Permission scenarios are not fully verified",
        impact:
          "Core RLS exists, but app-specific sharing/privacy behavior has incomplete rollback-only evidence.",
        evidence: missing.slice(0, 12).join("; "),
        recommendation:
          "Use the testing capability and test_app_database_access for the missing scenarios, then rerun Deep Security Scan. Keep intended public content public.",
        confidence: "confirmed",
      }),
    );
  return findings;
}
export function summarizeSecurityResult(
  files: ReviewFile[],
  findings: SecurityFinding[],
  stages: SecurityScanStage[],
  limitations: string[],
  model?: string,
) {
  const dedup = [...new Map(findings.map((f) => [f.id, f])).values()].slice(
    0,
    MAX_FINDINGS,
  );
  return {
    sourceHash: hashSource(files),
    filesReviewed: files.length,
    findings: dedup,
    stages,
    limitations: limitations
      .map((s) => redactSecurityText(s).slice(0, 600))
      .slice(0, 20),
    coverage:
      stages.some((s) => s.status === "not_run" || s.status === "failed") ||
      limitations.length
        ? ("partial" as const)
        : ("complete" as const),
    ...(model ? { model } : {}),
  };
}
