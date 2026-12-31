import { policyContractHash } from "./access-tests.js";
import type { AppDatabaseSchema } from "../../../src/types/app-database.js";
export interface AccessBuildWarning {
  kind: "rls";
  status: "needs_review";
  revision: number;
  contractHash: string;
  failedRounds: 5;
  issues: string[];
  recommendation: string;
}
export function accessBuildWarning(
  schema: AppDatabaseSchema,
  missing: string[],
): AccessBuildWarning {
  return {
    kind: "rls",
    status: "needs_review",
    revision: schema.revision,
    contractHash: policyContractHash(schema),
    failedRounds: 5,
    issues: missing.slice(0, 32),
    recommendation:
      "The website can be previewed, but database policy checks did not pass. Review these issues and ask the agent to fix them, optionally using a stronger model. RLS stays enabled.",
  };
}
export function approvedAccessWarning(
  saved: any,
  manifest: any,
  schema: AppDatabaseSchema,
) {
  const hash = policyContractHash(schema);
  return Boolean(
    saved?.kind === "rls" &&
      saved.failedRounds === 5 &&
      saved.revision === schema.revision &&
      saved.contractHash === hash &&
      manifest?.revision === schema.revision &&
      manifest?.contractHash === hash,
  );
}
