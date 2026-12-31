import { AppFunctionExecution } from "../../models/AppFunctionExecution.mongoose.js";
import { AppDatabaseError, databaseConfig } from "../app-database/config.js";
import type { InvocationContext } from "./data-broker.js";
import type { FunctionExecution } from "./local-executor.js";
export async function executeCloudFunction(
  context: InvocationContext,
  input: unknown,
): Promise<FunctionExecution> {
  if (process.env.BUMP_FUNCTION_RUNTIME !== "gke")
    throw new AppDatabaseError(
      "The cloud function runtime is not configured.",
      "APP_FUNCTION_RUNTIME_UNAVAILABLE",
      503,
    );
  await AppFunctionExecution.init();
  await AppFunctionExecution.create({
    id: context.invocationId,
    projectId: context.projectId,
    name: context.name,
    version: context.version,
    environment: databaseConfig().environment,
    status: "queued",
    context,
    input: input ?? null,
    deadlineAt: new Date(Date.now() + 65_000),
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  const deadline = Date.now() + 65_000;
  while (Date.now() < deadline) {
    const execution = await AppFunctionExecution.findOne({
      id: context.invocationId,
      projectId: context.projectId,
    })
      .select("+result")
      .lean();
    if (execution?.status === "succeeded")
      return {
        value: execution.result,
        logs: execution.logs || [],
        durationMs: execution.durationMs || 0,
      };
    if (execution?.status === "failed")
      throw new AppDatabaseError(
        "The isolated function could not complete. Inspect its invocation history.",
        execution.errorCode || "APP_FUNCTION_FAILED",
      );
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await AppFunctionExecution.updateOne(
    {
      id: context.invocationId,
      status: { $in: ["queued", "provisioning", "running"] },
    },
    { $set: { status: "failed", errorCode: "APP_FUNCTION_TIMEOUT" } },
  );
  throw new AppDatabaseError(
    "The isolated function exceeded its deadline.",
    "APP_FUNCTION_TIMEOUT",
    504,
  );
}
