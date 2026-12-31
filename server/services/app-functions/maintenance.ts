import { AppFunctionInvocation } from "../../models/AppFunction.mongoose.js";
import { dispatchOneJob, executeOneJob } from "./jobs.js";
import { databaseConfigured, databaseConfig } from "../app-database/config.js";
import { isLocalMode } from "../../local/config.js";
export function startAppWorkloadMaintenance() {
  if (
    !databaseConfigured() ||
    (!isLocalMode() && process.env.BUMP_FUNCTION_RUNTIME !== "gke")
  )
    return () => {};
  let stopped = false,
    running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      // Results from an interrupted bounded executor are uncertain, never silently replayed as fresh writes.
      await AppFunctionInvocation.updateMany(
        {
          environment: databaseConfig().environment,
          status: "running",
          createdAt: { $lt: new Date(Date.now() - 90_000) },
        },
        {
          $set: {
            status: "timed_out",
            errorCode: "APP_FUNCTION_WORKER_INTERRUPTED",
          },
        },
      );
      for (let index = 0; index < 4 && !stopped; index++)
        if (!(await dispatchOneJob())) break;
      if (!stopped) await executeOneJob();
    } catch {
      console.error(
        "[AppWorkloads] Maintenance tick failed; durable work remains queued.",
      );
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 2000);
  timer.unref();
  void tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
