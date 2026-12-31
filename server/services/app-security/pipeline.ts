import type { AppDatabaseSchema } from "../../../src/types/app-database.js";
import type {
  SecurityFinding,
  SecurityScanStage,
} from "../../../src/types/app-security.js";
import {
  finding,
  inspectSecurityPolicies,
  inspectSecuritySource,
  summarizeSecurityResult,
  redactSecurityText,
  type ReviewFile,
} from "./analysis.js";
import type { ModelSecurityReview } from "./reviewer.js";
import { securityReviewFailureDetail } from "./review-errors.js";
import type { SupabaseSecuritySnapshot } from "./snapshot.js";
export interface SecurityPipelineInput {
  projectId: string;
  files: ReviewFile[];
  schema?: AppDatabaseSchema;
  supabase?: SupabaseSecuritySnapshot;
  missing: string[];
  sourceIncomplete: boolean;
  backendUnavailable?: boolean;
  includeUi: boolean;
  purpose: string;
}
export interface SecurityPipelineDependencies {
  phase: (name: string) => Promise<void>;
  review: (
    files: ReviewFile[],
    schema: AppDatabaseSchema | undefined,
    purpose: string,
  ) => Promise<ModelSecurityReview | null>;
  testAccess: (input: unknown) => Promise<any>;
  ui: () => Promise<{
    status: "passed" | "not_run" | "findings";
    detail: string;
  }>;
}
export async function runSecurityPipeline(
  input: SecurityPipelineInput,
  deps: SecurityPipelineDependencies,
) {
  const findings: SecurityFinding[] = [],
    stages: SecurityScanStage[] = [],
    limitations: string[] = [];
  const stage = (
    id: string,
    label: string,
    status: SecurityScanStage["status"],
    detail: string,
  ) =>
    stages.push({
      id,
      label,
      status,
      detail: redactSecurityText(detail).slice(0, 1200),
    });
  await deps.phase("Checking source and database boundaries");
  findings.push(...inspectSecuritySource(input.files));
  stage(
    "source",
    "Source risk patterns",
    findings.length ? "findings" : "passed",
    `${input.files.length} bounded source files checked for supported credential and unsafe-input patterns. This is not proof of exploitability.`,
  );
  if (input.sourceIncomplete)
    limitations.push(
      "Source exceeded the bounded review or contained omitted files; this scan does not attest those files.",
    );
  if (input.schema) {
    const policyFindings = inspectSecurityPolicies(input.schema, input.missing);
    findings.push(...policyFindings);
    stage(
      "catalog",
      "Database catalog and RLS",
      input.schema.tables.every((t) => t.verified) ? "passed" : "findings",
      `Inspected actual managed definitions for ${input.schema.tables.length} tables. Intent and fixture coverage are reported separately.`,
    );
  } else if (input.supabase) {
    const { catalog, auth } = input.supabase;
    if (catalog) {
      const changed = catalog.tables.filter(table => table.policyStatus === "changed");
      for (const table of changed) {
        findings.push(finding({
          severity: "critical", category: "database", table: table.name,
          title: "Supabase table no longer matches its managed access rules",
          impact: "The effective policies, grants, or table definition differ from the app's managed contract.",
          evidence: `Live Supabase catalog verification failed for ${table.name}.`,
          recommendation: "Inspect the table in Supabase and restore the intended RLS rules and grants. Preserve legitimate public reads and verify owner-only writes.",
          confidence: "confirmed",
        }));
      }
      if (catalog.unrecognized) findings.push(finding({
        severity: "warning", category: "database",
        title: "Unrecognized relations in the app’s Supabase namespace",
        impact: "Bump could not verify their schema or access contract.",
        evidence: `${catalog.unrecognized} relation(s) lacked a valid managed definition.`,
        recommendation: "Review these relations and their access rules directly in Supabase.",
        confidence: "confirmed",
      }));
      if (catalog.unexpectedClientRoles?.length) findings.push(finding({
        severity: "critical", category: "authorization",
        title: "Supabase client roles differ from expected RLS boundaries",
        impact: "A missing role or privileged membership can invalidate the intended app access checks.",
        evidence: `Unexpected roles: ${catalog.unexpectedClientRoles.join(", ")}.`,
        recommendation: "Check the anon and authenticated role definitions and remove unintended privileged memberships in Supabase.",
        confidence: "confirmed",
      }));
      stage("catalog", "Supabase database catalog and RLS",
        changed.length || catalog.unrecognized || catalog.unexpectedClientRoles?.length ? "findings" : "passed",
        `Checked the live catalog for ${catalog.tables.length} managed table(s), including RLS, role grants, constraints and executable hooks. No application rows were read.`);
      if (catalog.truncated) limitations.push("The Supabase catalog exceeded the managed relation scan limit.");
    } else {
      stage("catalog", "Supabase database catalog and RLS", "not_run", "The bound Supabase catalog could not be read. Check the project connection and broker permissions.");
      limitations.push("Supabase catalog verification could not complete.");
    }
    stage("supabase-auth", "Supabase Auth configuration", auth ? "passed" : "not_run",
      auth ? `Read the current provider settings. Email sign-in ${auth.emailEnabled ? "enabled" : "disabled"}, sign-up ${auth.signupEnabled ? "enabled" : "disabled"}, email confirmation ${auth.emailConfirmationRequired ? "required" : "optional"}.`
        : "Supabase Auth configuration was unavailable.");
  } else
    stage(
      "catalog",
      "Database catalog and RLS",
      input.backendUnavailable ? "not_run" : "not_applicable",
      input.backendUnavailable
        ? "The native backend is not ready; no database assurance is claimed."
        : "No native application database is attached to this snapshot.",
    );
  await deps.phase("Reviewing app logic, permissions and data");
  let review: ModelSecurityReview | null = null;
  try {
    review = await deps.review(input.files, input.schema, input.purpose);
    if (review) {
      findings.push(...review.findings);
      stage(
        "logic",
        "App-specific AI code review",
        review.findings.length ? "findings" : "passed",
        "Read-only review of the supplied source, typed policies, Function scopes and product context; no code or grants were changed.",
      );
    } else {
      stage(
        "logic",
        "App-specific AI code review",
        "not_run",
        "The configured platform reviewer is unavailable. Deterministic checks are reported, but this is not a completed AI audit.",
      );
      limitations.push("App-specific AI review did not run.");
    }
  } catch (error) {
    stage(
      "logic",
      "App-specific AI code review",
      "failed",
      securityReviewFailureDetail(error),
    );
    limitations.push("App-specific AI review could not complete.");
  }
  if (input.schema?.tables.length) {
    await deps.phase("Testing isolated database permission scenarios");
    if (review?.tests) {
      try {
        const report = await deps.testAccess(review.tests);
        if (report.passed !== true) {
          findings.push(
            finding({
              severity: "warning",
              category: "authorization",
              title: "Permission fixtures found an access mismatch",
              impact:
                "Observed runtime permissions differ from one or more reviewed expected outcomes.",
              evidence: (report.cases || [])
                .filter((c: any) => !c.passed)
                .slice(0, 6)
                .map((c: any) => `${c.table}:${c.action}: ${c.name}`)
                .join("; "),
              recommendation:
                "Review the product intent and actual RLS with the failed synthetic cases. Fix the policy or an incorrect expectation deliberately; never weaken privacy merely to pass.",
              confidence: "review",
            }),
          );
        }
        stage(
          "permissions",
          "Real SQL permission fixtures",
          report.passed && report.complete ? "passed" : "findings",
          report.passed && report.complete
            ? "Current declared/runtime identity coverage is complete using rollback-only synthetic fixtures."
            : `Fixtures ran with rollback. ${Array.isArray(report.missing) ? report.missing.length : "Some"} required cases remain unverified; failed expectations need review.`,
        );
        if (!report.complete)
          limitations.push("Permission fixture coverage is incomplete.");
      } catch (error) {
        stage(
          "permissions",
          "Real SQL permission fixtures",
          "failed",
          `Fixtures could not complete: ${redactSecurityText(String((error as Error)?.message || "invalid test input")).slice(0, 800)}`,
        );
        limitations.push(
          "New permission fixtures did not complete; saved evidence is not substituted for a claimed new pass.",
        );
      }
    } else {
      stage(
        "permissions",
        "Saved SQL permission evidence",
        input.missing.length ? "not_run" : "passed",
        input.missing.length
          ? `${input.missing.length} identity/scenario cases need rollback-only evidence. No valid new fixture batch was available.`
          : "Existing current-version rollback-only fixture evidence covers the declared/runtime identities. No new SQL test run is claimed.",
      );
    }
  } else if (input.supabase) {
    stage("permissions", "Supabase runtime permission fixtures", "not_run",
      "Live catalog policies were reviewed separately. Supabase runtime role and row-level fixture execution is not available.");
    limitations.push("Supabase coverage is limited to the app’s managed relations and available Auth settings. Custom provider tables, external functions and runtime permission fixtures were not verified.");
  } else
    stage(
      "permissions",
      "Real SQL permission fixtures",
      "not_applicable",
      "No application tables in this snapshot.",
    );
  await deps.phase("Reviewing extended browser journeys");
  if (input.includeUi) {
    try {
      const ui = await deps.ui();
      stage("ui", "Extended UI verification", ui.status, ui.detail);
      if (ui.status === "findings")
        findings.push(
          finding({
            severity: "warning",
            category: "functional",
            title: "Extended UI checks need attention",
            impact:
              "The website build may work while a detailed synthetic interaction is incomplete or inconsistent.",
            evidence: ui.detail,
            recommendation:
              "Fetch the ui-testing capability and repair the indicated contract or actual UI. Rerun the scan; normal build success is separate.",
            confidence: "review",
          }),
        );
    } catch (error) {
      stage(
        "ui",
        "Extended UI verification",
        "findings",
        redactSecurityText(
          String((error as Error)?.message || "UI checks unavailable"),
        ),
      );
      limitations.push("Extended browser verification could not complete.");
    }
  } else
    stage(
      "ui",
      "Extended UI verification",
      "not_run",
      "Extended browser journeys were not requested.",
    );
  limitations.push(
    "No real customer accounts, OAuth sign-in, payment flow or production data mutation was exercised. Findings are not a guarantee of complete security.",
  );
  // The permanent assurance caveat does not itself make completed checks partial.
  const result = summarizeSecurityResult(
    input.files,
    findings,
    stages,
    limitations.slice(0, -1),
    review?.model,
  );
  result.limitations = limitations;
  return result;
}
