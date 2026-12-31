export const MAX_FAILED_VALIDATION_ROUNDS = 3;
export const MAX_BUILD_ATTEMPTS = 10;
export type ValidationStage = "database" | "build";
export class ValidationRepairLimitError extends Error {
  constructor(stage: ValidationStage, detail: string) {
    super(
      `Stopped after ${MAX_BUILD_ATTEMPTS} build_project attempts. Changes are preserved but the website did not pass compilation/runtime verification. Last failure: ${detail.slice(0, 1600)}`,
    );
    this.name = "ValidationRepairLimitError";
  }
}
export const infrastructureVerificationFailure = (message: string) =>
  /Remote operation failed[^\n]*(?:unavailable|\b5\d\d\b|ECONNREFUSED|ECONNRESET|ETIMEDOUT)|runner[^\n]*(?:unavailable|not ready|disconnected)|Runner diagnostics need the current stateful UI engine|APP_DATABASE_(?:BUSY|TIMEOUT)|database capacity is busy|Could not reach Bump AI|Failed to fetch|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT)\b/i.test(
    message,
  );
/** Edits/reads do not reset failed repair rounds. Only a fully verified stage does. */
export class ValidationRepairBudget {
  private buildAttempts = 0;
  private stages: Record<ValidationStage, { failed: number; round: number }> = {
    database: { failed: 0, round: -1 },
    build: { failed: 0, round: -1 },
  };
  beginBuild() {
    if (this.buildAttempts >= MAX_BUILD_ATTEMPTS)
      throw new ValidationRepairLimitError(
        "build",
        "The per-request build attempt limit is exhausted.",
      );
    this.buildAttempts++;
  }
  fail(stage: ValidationStage, round: number, detail: string) {
    const state = this.stages[stage];
    if (state.round !== round) {
      state.failed = Math.min(MAX_FAILED_VALIDATION_ROUNDS, state.failed + 1);
      state.round = round;
    }
    if (stage === "build" && this.buildAttempts >= MAX_BUILD_ATTEMPTS)
      throw new ValidationRepairLimitError(stage, detail);
    return this.message(stage);
  }
  pass(stage: ValidationStage) {
    this.stages[stage] = { failed: 0, round: -1 };
  }
  exhausted(stage: ValidationStage) {
    return (
      stage === "database" &&
      this.stages.database.failed >= MAX_FAILED_VALIDATION_ROUNDS
    );
  }
  message(stage: ValidationStage) {
    return stage === "build"
      ? `build_project attempts used: ${this.buildAttempts}/${MAX_BUILD_ATTEMPTS}. File edits and other tools do not consume build attempts.`
      : this.exhausted("database")
        ? "Three optional verification rounds failed. Stop automatic test retries for this request and build the website normally. Keep unresolved findings for Deep Security Scan; never disable RLS or claim unperformed tests passed."
        : `RLS verification: ${this.stages.database.failed}/${MAX_FAILED_VALIDATION_ROUNDS} failed rounds. Group changes before retesting; only complete RLS evidence resets this count, not a passing partial batch.`;
  }
}
export function databaseValidationOutcome(tool: string, result: unknown) {
  if (!["test_app_database_access", "verify_app_backend"].includes(tool))
    return null;
  let data: any = result;
  if (typeof data === "string") {
    if (data.startsWith("Tool execution failed:"))
      return { failed: true, complete: false, detail: data };
    try {
      data = JSON.parse(data);
    } catch {
      return {
        failed: true,
        complete: false,
        detail:
          "The validation tool returned no structured verification result.",
      };
    }
  }
  return {
    failed:
      tool === "test_app_database_access" ? data?.passed === false : false,
    complete:
      tool === "test_app_database_access"
        ? data?.complete === true
        : data?.verification?.scope !== "basic" && data?.verification?.readyForBuild === true &&
          !data?.verification?.policyFixtures?.missingCommands?.length,
    detail: typeof result === "string" ? result : JSON.stringify(result),
  };
}
export function rlsVerificationFailure(error: unknown) {
  let next: any = error;
  for (let i = 0; i < 5 && next; i++, next = next.cause)
    if (
      next.code === "APP_DATABASE_ACCESS_TEST_REQUIRED" ||
      /Run rollback-only policy fixtures for missing|policy fixture coverage is incomplete/.test(
        String(next.message),
      )
    )
      return true;
  return false;
}
