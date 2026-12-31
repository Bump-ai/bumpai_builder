import express from "express";
import rateLimit from "express-rate-limit";
import { createSecurityRepair } from "../services/app-security/repairs.js";
import { AppDatabaseError } from "../services/app-database/config.js";
import {
  appSecurityState,
  queueSecurityScan,
  securityFixContext,
} from "../services/app-security/service.js";
import {
  dependencyAuditState,
  scanProjectDependencies,
  dependencyFixContext,
} from "../services/app-security/dependencies.js";
const router = express.Router({ mergeParams: true });
router.use(
  rateLimit({
    windowMs: 60_000,
    limit: 60,
    keyGenerator: (req) => req.userId!,
  }),
);
const manage = (req: express.Request) =>
  ["owner", "admin"].includes(req.userProjectRole || "");
const action =
  (write: boolean, fn: (req: express.Request) => Promise<unknown>) =>
  async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (write && !manage(req))
        throw new AppDatabaseError(
          "Only project owners and workspace admins can start scans or prepare fixes.",
          "APP_SECURITY_FORBIDDEN",
          403,
        );
      res.json(await fn(req));
    } catch (error) {
      const safe =
        error instanceof AppDatabaseError
          ? error
          : new AppDatabaseError(
              "Security review is unavailable. Retry later.",
              "APP_SECURITY_UNAVAILABLE",
              503,
            );
      res
        .status(safe.statusCode)
        .json({ error: safe.message, code: safe.code });
    }
  };
router.get(
  "/",
  action(false, (req) =>
    appSecurityState(String(req.project._id), manage(req), req.userId!),
  ),
);
router.post(
  "/repairs",
  action(true, req => createSecurityRepair(String(req.project._id), req.userId!, req.body)),
);
router.post(
  "/scans",
  action(true, (req) =>
    queueSecurityScan(String(req.project._id), req.userId!, req.body),
  ),
);
router.get(
  "/dependencies",
  action(false, (req) =>
    dependencyAuditState(String(req.project._id), manage(req)),
  ),
);
router.post(
  "/dependencies/scans",
  action(true, (req) =>
    scanProjectDependencies(String(req.project._id), req.userId!, req.body),
  ),
);
router.post(
  "/dependencies/:id/fix-context",
  action(true, (req) =>
    dependencyFixContext(String(req.project._id), String(req.params.id)),
  ),
);
router.post(
  "/scans/:id/fix-context",
  action(true, (req) =>
    securityFixContext(
      String(req.project._id),
      String(req.params.id),
      req.body?.findings,
      req.userId!,
    ),
  ),
);
export default router;
