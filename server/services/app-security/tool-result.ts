import type { AppSecurityState } from "../../../src/types/app-security.js";
/** Give the agent current, focused evidence rather than eight full historical reports. */
export function securityToolResult(state: AppSecurityState) {
  const latest = state.scans[0];
  if (!latest)
    return {
      success: true,
      build: state.build,
      scan: null,
      instructions: [
        "No Deep Security Scan has run. Open Security to choose a provider/model before starting one. Normal website builds remain separate.",
      ],
    };
  const report = latest.result,
    rank = { critical: 0, warning: 1, info: 2 },
    all = report?.findings || [];
  const findings = [...all]
    .sort((a, b) => rank[a.severity] - rank[b.severity])
    .slice(0, 12)
    .map((f) => ({
      ...f,
      evidence: f.evidence.slice(0, 240),
      impact: f.impact.slice(0, 240),
      recommendation: f.recommendation.slice(0, 240),
    }));
  return {
    success: true,
    build: state.build,
    scan: {
      id: latest.id,
      status: latest.status,
      phase: latest.phase,
      stale: latest.stale,
      reviewer: latest.reviewer,
      ...(latest.error ? { error: latest.error } : {}),
      ...(report
        ? {
            report: {
              coverage: report.coverage,
              filesReviewed: report.filesReviewed,
              stages: report.stages,
              findingCount: all.length,
              counts: {
                critical: all.filter((f) => f.severity === "critical").length,
                warning: all.filter((f) => f.severity === "warning").length,
                info: all.filter((f) => f.severity === "info").length,
              },
              findings,
              remainingFindings: Math.max(0, all.length - findings.length),
              limitations: report.limitations,
            },
          }
        : {}),
    },
    instructions: [
      "This is the latest scan with up to twelve prioritized finding summaries. Open Security for the complete report and explicitly select fixes; current database definitions remain available through get_app_database_schema. Do not repeatedly poll or treat findings as website-build failures. Report stale results and missing coverage honestly.",
    ],
  };
}
