import express from "express";
import rateLimit from "express-rate-limit";
import { createHash } from "node:crypto";
import { AppFunctionExecution } from "../models/AppFunctionExecution.mongoose.js";
import { tokenHash } from "../services/app-auth/policy.js";
import {
  AppDatabaseError,
  databaseConfig,
} from "../services/app-database/config.js";
import {
  assertInvocationAdmission,
  brokerFunctionData,
  type InvocationContext,
} from "../services/app-functions/data-broker.js";
import { loadFunctionArtifact } from "../services/app-functions/registry.js";
import {
  resolveFunctionSecrets,
  assertNoFunctionSecretDisclosure,
} from "../services/app-functions/secret-grants.js";
const router = express.Router();
router.use(
  express.json({ limit: "280kb" }),
  rateLimit({ windowMs: 60_000, limit: 1000 }),
);
router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
const run =
  (
    action: (
      req: express.Request,
      res: express.Response,
      execution: any,
    ) => Promise<unknown>,
  ) =>
  async (req: express.Request, res: express.Response) => {
    let execution: any;
    try {
      const token =
          req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1],
        id = String(req.params.id);
      if (!token || !/^[a-f0-9-]{36}$/.test(id))
        throw new AppDatabaseError(
          "Invalid function capability.",
          "APP_FUNCTION_CAPABILITY_DENIED",
          403,
        );
      execution = await AppFunctionExecution.findOne({
        id,
        environment: databaseConfig().environment,
        secretHash: tokenHash(token),
        status: "running",
        deadlineAt: { $gt: new Date() },
      })
        .select("+input +context +rpcResults")
        .lean();
      if (!execution)
        throw new AppDatabaseError(
          "Function capability expired or is unavailable.",
          "APP_FUNCTION_CAPABILITY_DENIED",
          403,
        );
      await assertInvocationAdmission(execution.context as InvocationContext);
      await action(req, res, execution);
    } catch (error) {
      if (
        execution &&
        error instanceof AppDatabaseError &&
        [
          "APP_FUNCTION_SECRET_REVOKED",
          "APP_FUNCTION_SECRET_CHANGED",
          "APP_FUNCTION_SECRET_OUTPUT_BLOCKED",
        ].includes(error.code)
      ) {
        await AppFunctionExecution.updateOne(
          { id: execution.id, status: "running" },
          {
            $set: {
              status: "failed",
              errorCode: error.code,
              result: null,
              logs: [],
            },
          },
        );
      }
      const safe =
        error instanceof AppDatabaseError
          ? error
          : new AppDatabaseError(
              "The function broker request could not complete.",
              "APP_FUNCTION_BROKER_FAILED",
            );
      res
        .status(safe.statusCode)
        .json({ error: safe.message, code: safe.code });
    }
  };
router.get(
  "/:id/bootstrap",
  run(async (_req, res, execution) => {
    const artifact = await loadFunctionArtifact(
      execution.projectId,
      execution.name,
      execution.version,
    );
    const context = execution.context as InvocationContext;
    res.json({
      source: artifact.source,
      secrets: await resolveFunctionSecrets(context),
      input: execution.input ?? null,
      identity:
        context.caller.kind === "user"
          ? (context.caller.identity ?? null)
          : null,
    });
  }),
);
router.post(
  "/:id/data",
  run(async (req, res, execution) => {
    const operation = req.body?.operation;
    if (
      typeof operation !== "string" ||
      !/^(?:[0-9]|1[0-9])$/.test(operation) ||
      Buffer.byteLength(JSON.stringify(req.body.query ?? null)) > 72_000
    )
      throw new AppDatabaseError(
        "Use a bounded data request and operation identity 0–19.",
      );
    const hash = createHash("sha256")
        .update(JSON.stringify(req.body.query ?? null))
        .digest("hex"),
      prior = execution.rpcResults?.[operation];
    if (prior) {
      if (prior.hash !== hash)
        throw new AppDatabaseError(
          "Operation identity has different input.",
          "APP_FUNCTION_RPC_CONFLICT",
          409,
        );
      if (prior.status !== "done")
        throw new AppDatabaseError(
          "The data operation is already running.",
          "APP_FUNCTION_RPC_RUNNING",
          409,
        );
      return prior.error
        ? res.status(400).json({ error: prior.error })
        : res.json(prior.value);
    }
    const reserved = await AppFunctionExecution.updateOne(
      {
        id: execution.id,
        status: "running",
        deadlineAt: { $gt: new Date() },
        rpcIds: { $ne: operation },
      },
      {
        $push: { rpcIds: operation },
        $set: { [`rpcResults.${operation}`]: { hash, status: "running" } },
      },
    );
    if (reserved.modifiedCount !== 1)
      throw new AppDatabaseError(
        "The data operation changed or expired.",
        "APP_FUNCTION_RPC_RUNNING",
        409,
      );
    try {
      const artifact = await loadFunctionArtifact(
          execution.projectId,
          execution.name,
          execution.version,
        ),
        value = await brokerFunctionData(
          execution.context,
          artifact,
          req.body.query,
          operation,
        );
      await AppFunctionExecution.updateOne(
        { id: execution.id, status: "running" },
        {
          $set: {
            [`rpcResults.${operation}`]: { hash, status: "done", value },
          },
        },
      );
      res.json(value);
    } catch (error) {
      const message =
        error instanceof AppDatabaseError
          ? error.message
          : "The data operation could not complete.";
      await AppFunctionExecution.updateOne(
        { id: execution.id, status: "running" },
        {
          $set: {
            [`rpcResults.${operation}`]: {
              hash,
              status: "done",
              error: message,
            },
          },
        },
      );
      res.status(400).json({ error: message });
    }
  }),
);
router.post(
  "/:id/log",
  run(async (req, res, execution) => {
    if (execution.context.secretGrant) return res.json({ accepted: true });
    const message = String(req.body?.message ?? "")
      .replace(/Bearer\s+[\w.~-]+/gi, "Bearer [redacted]")
      .replace(/\b[\w-]{43}\b/g, "[redacted]")
      .slice(0, 2000);
    await AppFunctionExecution.updateOne(
      { id: execution.id, status: "running", "logs.19": { $exists: false } },
      { $push: { logs: { at: new Date().toISOString(), message } } },
    );
    res.json({ accepted: true });
  }),
);
router.post(
  "/:id/result",
  run(async (req, res, execution) => {
    const failed = req.body?.failed === true,
      value = req.body?.value ?? null;
    if (Buffer.byteLength(JSON.stringify(value)) > 65_536)
      throw new AppDatabaseError("Function result exceeds 64 KB.");
    await assertNoFunctionSecretDisclosure(execution.context, value);
    const updated = await AppFunctionExecution.updateOne(
      { id: execution.id, status: "running", deadlineAt: { $gt: new Date() } },
      {
        $set: {
          status: failed ? "failed" : "succeeded",
          errorCode: failed ? "APP_FUNCTION_FAILED" : undefined,
          result: failed ? null : value,
          durationMs: Math.max(
            0,
            Date.now() - new Date(execution.createdAt).getTime(),
          ),
        },
      },
    );
    if (updated.modifiedCount !== 1)
      throw new AppDatabaseError(
        "The invocation expired or already completed.",
      );
    res.json({ accepted: true });
  }),
);
export default router;
