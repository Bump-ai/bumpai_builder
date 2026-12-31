import express from "express";
import rateLimit from "express-rate-limit";
import ProjectMetadata from "../models/ProjectMetadata.mongoose.js";
import { appCallback } from "../services/app-auth/policy.js";
import { sessionUser } from "../services/app-auth/accounts.js";
import { requireProjectBackend } from "../services/app-database/service.js";
import {
  runtimeQuery,
  runtimeTransaction,
} from "../services/app-database/runtime.js";
import { AppDatabaseError } from "../services/app-database/config.js";
import { assertDatabaseVerified } from "../services/app-database/schema.js";
import { recordBackendMetric } from "../services/app-database/metrics.js";
import { mayReadAnonymously } from "../services/app-database/policies.js";
const router = express.Router();
router.use(
  express.json({ limit: "72kb" }),
  rateLimit({ windowMs: 60_000, limit: 120 }),
);
router.use("/:projectId", async (req, res) => {
  const started = performance.now();
  if (
    req.method === "POST" &&
    /^[a-f0-9]{24}$/.test(String(req.params.projectId))
  )
    res.once("finish", () => {
      void recordBackendMetric(
        String(req.params.projectId),
        "runtime",
        performance.now() - started,
        res.statusCode >= 400,
      );
    });
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const projectId = String(req.params.projectId);
    if (!/^[a-f0-9]{24}$/.test(projectId))
      throw new AppDatabaseError("Invalid project.");
    const project = await ProjectMetadata.findOne({
      _id: projectId,
      status: { $ne: "deleted" },
    });
    if (!project || typeof req.headers.origin !== "string")
      throw new AppDatabaseError(
        "App origin required.",
        "APP_DATABASE_FORBIDDEN",
        403,
      );
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization",
    );
    // Preflight is not authorization. The POST below still checks the exact app
    // origin for sessions/writes; public reads are admitted only by verified RLS.
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Origin", "*");
      return res.sendStatus(204);
    }
    if (req.method !== "POST") return res.sendStatus(405);
    const backend = await requireProjectBackend(projectId);
    let origin = req.headers.origin;
    try {
      await appCallback(`${origin}/?bump_auth=verify`, project);
    } catch {
      // Public-read tables are intentionally public, including in the isolated
      // build browser. Never attach an identity or permit a write on this path.
      const schema =
        !req.headers.authorization && req.body?.action === "select"
          ? await assertDatabaseVerified(projectId, [req.body.table])
          : null;
      const table = schema?.tables.find(
        (table) =>
          table.name === req.body.table &&
          mayReadAnonymously(table, schema.tables),
      );
      if (!table)
        throw new AppDatabaseError(
          "This app origin is not allowed.",
          "APP_DATABASE_FORBIDDEN",
          403,
        );
      origin = "*";
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    let user;
    if (req.headers.authorization) {
      try {
        user = await sessionUser(projectId, token);
      } catch {
        return res.status(401).json({
          error: "Sign in again.",
          code: "APP_DATABASE_SIGN_IN_REQUIRED",
        });
      }
    }
    const identity = user
      ? { id: String(user._id), kind: user.isAnonymous ? "guest" : "member" }
      : undefined;
    if (req.body?.action === "transaction")
      return res.json(
        await runtimeTransaction(projectId, req.body, identity, {
          scope: `${backend.authEpoch}:${user?.credentialRevision || 0}`,
        }),
      );
    res.json(
      await runtimeQuery(
        projectId,
        req.body,
        user
          ? {
              id: String(user._id),
              kind: user.isAnonymous ? "guest" : "member",
            }
          : undefined,
      ),
    );
  } catch (error) {
    const safe =
      error instanceof AppDatabaseError
        ? error
        : new AppDatabaseError(
            "The database request could not complete. Check the record fields or try again shortly.",
            "APP_DATABASE_REQUEST_FAILED",
          );
    res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
});
export default router;
