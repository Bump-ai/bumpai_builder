import test from "node:test";
import assert from "node:assert/strict";
import {
  redactSecurityText,
  finding,
} from "../services/app-security/analysis.js";
import { securityToolResult } from "../services/app-security/tool-result.js";
test("review redaction also covers prefixed secret names, short passwords and structured token fields", () => {
  for (const value of [
    'AWS_SECRET_ACCESS_KEY="synthetic-opaque-value"',
    '"sessionToken":"synthetic-opaque-value"',
    "signingKey='synthetic-opaque-value'",
    'password="123"',
  ])
    assert.ok(
      !redactSecurityText(value).includes(
        value.includes("123") ? "123" : "synthetic-opaque-value",
      ),
    );
  assert.deepEqual(
    JSON.parse(
      redactSecurityText(
        '{"sessionToken":"opaque-test-value","title":"Keep this context"}',
      ),
    ),
    { sessionToken: "[redacted]", title: "Keep this context" },
  );
});
test("agent scan status returns only current prioritized summaries and preserves honest totals/coverage", () => {
  const findings = Array.from({ length: 80 }, (_, i) =>
    finding({
      severity: i === 79 ? "critical" : "info",
      category: "authorization",
      title: `Finding ${i}`,
      impact: "i".repeat(1000),
      evidence: "e".repeat(1000),
      recommendation: "r".repeat(1000),
      confidence: "review",
    }),
  );
  const current: any = {
    id: "current",
    status: "completed",
    phase: "Review complete",
    stale: true,
    result: {
      findings,
      coverage: "partial",
      filesReviewed: 20,
      stages: [],
      limitations: ["Missing browser coverage"],
    },
  };
  const result = securityToolResult({
    canManage: true,
    build: { succeeded: true, deepReviewSeparate: true },
    version: {} as any,
    scans: [current, { ...current, id: "old" }],
  });
  assert.equal(result.scan!.id, "current");
  assert.equal(result.scan!.report!.findingCount, 80);
  assert.equal(result.scan!.report!.findings.length, 12);
  assert.equal(result.scan!.report!.findings[0].severity, "critical");
  assert.equal(result.scan!.report!.remainingFindings, 68);
  assert.equal(result.scan!.report!.coverage, "partial");
  assert.equal(result.scan!.stale, true);
  assert.equal(result.build.succeeded, true);
  assert.ok(JSON.stringify(result).length < 16000);
  assert.equal(
    securityToolResult({
      canManage: true,
      build: { succeeded: true, deepReviewSeparate: true },
      version: {} as any,
      scans: [],
    }).scan,
    null,
  );
});
