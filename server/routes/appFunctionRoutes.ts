import express from "express";
import rateLimit from "express-rate-limit";
import ProjectMetadata from "../models/ProjectMetadata.mongoose.js";
import {
  AppDatabaseError,
  appIdentifier,
} from "../services/app-database/config.js";
import { appCallback } from "../services/app-auth/policy.js";
import { sessionUser } from "../services/app-auth/accounts.js";
import { invokeFunction } from "../services/app-functions/invoke.js";
import { validSupabaseBearer } from "../services/app-functions/supabase-session.js";
const router = express.Router();
router.use(
  express.json({ limit: "72kb" }),
  rateLimit({ windowMs: 60_000, limit: 60 }),
);
router.all("/:projectId/:name", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const projectId = String(req.params.projectId),
      name = appIdentifier(req.params.name);
    if (!/^[a-f0-9]{24}$/.test(projectId))
      throw new AppDatabaseError("Invalid project.");
    const project = await ProjectMetadata.findOne({
      _id: projectId,
      status: { $ne: "deleted" },
    });
    if (!project)
      throw new AppDatabaseError(
        "Project not found.",
        "APP_FUNCTION_NOT_FOUND",
        404,
      );
    if (req.headers.origin) {
      await appCallback(`${req.headers.origin}/?bump_auth=verify`, project);
      res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
      res.setHeader("Vary", "Origin");
    }
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization",
      );
      return res.sendStatus(204);
    }
    if (req.method !== "POST") return res.sendStatus(405);
    let identity: { id: string } | undefined;
    let supabaseToken: string | undefined;
    if (req.headers.authorization) {
      const token = req.headers.authorization.match(/^Bearer ([\w.-]+)$/)?.[1];
      try {
        if (validSupabaseBearer(token)) supabaseToken = token;
        else {
          const user = await sessionUser(projectId, token && /^[\w-]{43}$/.test(token) ? token : undefined);
          identity = { id: String(user._id) };
        }
      } catch {
        throw new AppDatabaseError(
          "Sign in again.",
          "APP_FUNCTION_AUTH_REQUIRED",
          401,
        );
      }
    }
    res.json(
      await invokeFunction(
        projectId,
        name,
        req.body?.input,
        String(req.body?.id),
        { kind: "user", identity },
        undefined,
        supabaseToken,
      ),
    );
  } catch (error) {
    const safe =
      error instanceof AppDatabaseError
        ? error
        : new AppDatabaseError(
            "This function could not complete the request.",
            "APP_FUNCTION_FAILED",
          );
    res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
});
export default router;
