import express from "express";
import {
  reviewEditorSchema,
  executeEditorSchema,
} from "../services/app-database/editor-schema.js";
import path from "node:path";
import { randomUUID } from "node:crypto";
import rateLimit from "express-rate-limit";
import { AppDatabaseError } from "../services/app-database/config.js";
import {
  databaseState,
  ensureProjectBackend,
  requireProjectBackend,
  pauseBackend,
} from "../services/app-database/service.js";
import {
  getDatabaseSchema,
  applyDatabaseMigration,
  assertDatabaseVerified,
} from "../services/app-database/schema.js";
import { executeAppSql } from "../services/app-database/postgres.js";
import {
  appIdentifier,
  quoteIdentifier as q,
} from "../services/app-database/config.js";
import {
  listProjectBackups,
  createProjectBackup,
  restoreProjectBackup,
  exportProjectData,
  recoveryStatus,
  reconcileProjectRecovery,
} from "../services/app-database/backups.js";
import {
  readGrid,
  exportGrid,
  type GridRequest,
} from "../services/app-database/grid.js";
import {
  runEditorQuery,
  cancelEditorQuery,
  editorHistory,
  reviewEditorQuery,
} from "../services/app-database/editor.js";
import { backendMetrics } from "../services/app-database/metrics.js";
import { databaseHealth } from "../services/app-database/health.js";
import {
  reviewDatabaseRemoval,
  removeProjectDatabase,
  undoDatabaseRemoval,
} from "../services/app-database/lifecycle.js";
import {
  queueBackendOperation,
  listBackendOperations,
  backendOperation,
  downloadBackendExport,
} from "../services/app-database/operations.js";
import { validateAppSql } from "../services/app-database/sql.js";
import {
  listProjectSecrets,
  saveProjectSecret,
  deleteProjectSecret,
} from "../services/app-database/secrets.js";
import {
  deployFunction,
  listFunctions,
  functionDetails,
  setFunctionState,
  loadFunctionArtifact,
} from "../services/app-functions/registry.js";
import { invokeFunction } from "../services/app-functions/invoke.js";
import {
  listFunctionSecretGrants,
  setFunctionSecretGrant,
} from "../services/app-functions/secret-grants.js";
import {
  configureJob,
  listJobs,
  jobDetails,
  toggleJob,
  runJobNow,
  retryJobRun,
  deleteJob,
} from "../services/app-functions/jobs.js";
const router = express.Router({ mergeParams: true });
router.use(
  rateLimit({
    windowMs: 60_000,
    limit:
      process.env.BUMP_LOCAL_MODE === "true" &&
      process.env.NODE_ENV !== "production" &&
      process.env.BUMP_DATABASE_UI_FIXTURE === "true"
        ? 1000
        : 120,
    keyGenerator: (req) => req.userId!,
  }),
);
const manage = (req: express.Request) =>
  ["owner", "admin"].includes(req.userProjectRole || "");
const owner = (req: express.Request) => {
  if (req.userProjectRole !== "owner")
    throw new AppDatabaseError(
      "Only the project owner can manage secrets.",
      "APP_DATABASE_FORBIDDEN",
      403,
    );
};
const action =
  (
    fn: (req: express.Request, res: express.Response) => Promise<unknown>,
    readSchema = false,
  ) =>
  async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (!readSchema && !manage(req))
        throw new AppDatabaseError(
          "Only project owners and workspace admins can manage this backend.",
          "APP_DATABASE_FORBIDDEN",
          403,
        );
      await fn(req, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const safe =
        error instanceof AppDatabaseError
          ? error
          : new AppDatabaseError(
              "The backend request could not complete. Check the schema and fields or try again.",
              "APP_DATABASE_REQUEST_FAILED",
            );
      res
        .status(safe.statusCode)
        .json({ error: safe.message, code: safe.code });
    }
  };
router.get(
  "/status",
  action(
    async (req, res) =>
      res.json({
        ...(await databaseState(String(req.project._id), manage(req))),
        canExportAccounts: req.userProjectRole === "owner",
        canManageSecrets: req.userProjectRole === "owner",
      }),
    true,
  ),
);
router.get(
  "/secrets",
  action(async (req, res) => {
    owner(req);
    res.json(await listProjectSecrets(String(req.project._id)));
  }),
);
router.get(
  "/secret-grants",
  action(async (req, res) => {
    owner(req);
    res.json(await listFunctionSecretGrants(String(req.project._id)));
  }),
);
router.post(
  "/secret-grants",
  action(async (req, res) => {
    owner(req);
    res.json(
      await setFunctionSecretGrant(
        String(req.project._id),
        req.body,
        req.userId!,
      ),
    );
  }),
);
router.post(
  "/secrets",
  action(async (req, res) => {
    owner(req);
    res.json(await saveProjectSecret(String(req.project._id), req.body));
  }),
);
router.post(
  "/secrets/:name/delete",
  action(async (req, res) => {
    owner(req);
    if (req.body?.confirmation !== req.params.name)
      throw new AppDatabaseError(
        "Type the exact secret name before deleting it.",
      );
    res.json(
      await deleteProjectSecret(
        String(req.project._id),
        req.params.name,
        req.body?.expectedRevision,
      ),
    );
  }),
);
router.get(
  "/metrics",
  action(async (req, res) =>
    res.json(
      await backendMetrics(
        String(req.project._id),
        Number(req.query.days || 7),
      ),
    ),
  ),
);
router.get(
  "/health",
  action(async (req, res) =>
    res.json(await databaseHealth(String(req.project._id))),
  ),
);
router.post(
  "/removal/review",
  action(async (req, res) =>
    res.json(
      await reviewDatabaseRemoval(
        String(req.project._id),
        req.userId!,
        String(req.project.name),
      ),
    ),
  ),
);
router.post(
  "/removal",
  action(async (req, res) =>
    res.json(
      await removeProjectDatabase(
        String(req.project._id),
        req.userId!,
        String(req.project.name),
        req.body,
      ),
    ),
  ),
);
router.post(
  "/removal/undo",
  action(async (req, res) => {
    if (req.body?.confirmed !== true)
      throw new AppDatabaseError("Confirm recovery from quarantine.");
    res.json(await undoDatabaseRemoval(String(req.project._id)));
  }),
);
router.get(
  "/recovery",
  action(async (req, res) =>
    res.json(await recoveryStatus(String(req.project._id))),
  ),
);
router.post(
  "/recovery/reconcile",
  action(async (req, res) => {
    if (req.body?.confirmed !== true)
      throw new AppDatabaseError(
        "Review the interrupted recovery before reconciling it.",
      );
    res.json(await reconcileProjectRecovery(String(req.project._id)));
  }),
);
router.get(
  "/sql/history",
  action(async (req, res) =>
    res.json({ queries: await editorHistory(String(req.project._id)) }),
  ),
);
router.post(
  "/sql/format",
  action(async (req, res) => {
    if (!["read", "write"].includes(req.body?.mode))
      throw new AppDatabaseError("Choose a query mode.");
    res.json({ sql: validateAppSql(req.body.sql, req.body.mode).sql });
  }),
);
router.post(
  "/sql/schema/review",
  action(async (req, res) =>
    res.json(
      await reviewEditorSchema(String(req.project._id), req.userId!, req.body),
    ),
  ),
);
router.post(
  "/sql/schema",
  action(async (req, res) =>
    res.json(
      await executeEditorSchema(String(req.project._id), req.userId!, req.body),
    ),
  ),
);
router.post(
  "/sql",
  action(async (req, res) => {
    await requireProjectBackend(String(req.project._id));
    res.json(
      await runEditorQuery(String(req.project._id), req.userId!, req.body),
    );
  }),
);
router.post(
  "/sql/review",
  action(async (req, res) =>
    res.json(
      await reviewEditorQuery(String(req.project._id), req.userId!, req.body),
    ),
  ),
);
router.post(
  "/sql/:queryId/cancel",
  action(async (req, res) =>
    res.json(
      await cancelEditorQuery(
        String(req.project._id),
        req.userId!,
        String(req.params.queryId),
      ),
    ),
  ),
);
router.post(
  "/setup",
  action(async (req, res) => {
    await ensureProjectBackend(String(req.project._id));
    res.json(await databaseState(String(req.project._id), true));
  }),
);
router.get(
  "/schema",
  action(async (req, res) => {
    const state = await databaseState(String(req.project._id), manage(req));
    if (!["ready", "paused"].includes(state.status))
      throw new AppDatabaseError("Set up this database first.");
    res.json(await getDatabaseSchema(String(req.project._id)));
  }, true),
);
router.post(
  "/migrations",
  action(async (req, res) => {
    await requireProjectBackend(String(req.project._id));
    res.json(
      await applyDatabaseMigration(
        String(req.project._id),
        req.body.tables,
        req.body.expectedRevision,
      ),
    );
  }),
);
router.post(
  "/pause",
  action(async (req, res) => {
    if (typeof req.body?.paused !== "boolean")
      throw new AppDatabaseError("Choose pause or resume.");
    await pauseBackend(String(req.project._id), req.body.paused);
    res.json(await databaseState(String(req.project._id), true));
  }),
);
router.post(
  "/verify",
  action(async (req, res) =>
    res.json(await assertDatabaseVerified(String(req.project._id))),
  ),
);
router.get(
  "/jobs",
  action(async (req, res) =>
    res.json({ jobs: await listJobs(String(req.project._id)) }),
  ),
);
router.post(
  "/jobs",
  action(async (req, res) =>
    res.json(await configureJob(String(req.project._id), req.body)),
  ),
);
router.get(
  "/jobs/:id",
  action(async (req, res) =>
    res.json(await jobDetails(String(req.project._id), String(req.params.id))),
  ),
);
router.patch(
  "/jobs/:id",
  action(async (req, res) =>
    res.json(
      await toggleJob(String(req.project._id), String(req.params.id), req.body),
    ),
  ),
);
router.delete(
  "/jobs/:id",
  action(async (req, res) =>
    res.json(
      await deleteJob(
        String(req.project._id),
        String(req.params.id),
        req.body?.expectedRevision ?? Number(req.query.revision),
      ),
    ),
  ),
);
router.post(
  "/jobs/:id/run",
  action(async (req, res) =>
    res.json(
      await runJobNow(
        String(req.project._id),
        String(req.params.id),
        String(req.body?.id),
      ),
    ),
  ),
);
router.post(
  "/job-runs/:id/retry",
  action(async (req, res) =>
    res.json(await retryJobRun(String(req.project._id), String(req.params.id))),
  ),
);
router.get(
  "/functions",
  action(async (req, res) =>
    res.json({ functions: await listFunctions(String(req.project._id)) }),
  ),
);
router.post(
  "/functions",
  action(async (req, res) =>
    res.json(
      await deployFunction(String(req.project._id), req.body, req.userId!),
    ),
  ),
);
router.get(
  "/functions/:name",
  action(async (req, res) =>
    res.json(
      await functionDetails(
        String(req.project._id),
        appIdentifier(req.params.name),
        { from: req.query.from, to: req.query.to },
      ),
    ),
  ),
);
router.patch(
  "/functions/:name",
  action(async (req, res) =>
    res.json(
      await setFunctionState(
        String(req.project._id),
        appIdentifier(req.params.name),
        req.body,
      ),
    ),
  ),
);
router.get(
  "/functions/:name/versions/:version/source",
  action(async (req, res) => {
    const artifact = await loadFunctionArtifact(
      String(req.project._id),
      appIdentifier(req.params.name),
      String(req.params.version),
    );
    res.json({ source: artifact.source });
  }),
);
router.post(
  "/functions/:name/test",
  action(async (req, res) =>
    res.json(
      await invokeFunction(
        String(req.project._id),
        appIdentifier(req.params.name),
        req.body?.input,
        String(req.body?.id),
        { kind: "test", actor: req.userId! },
      ),
    ),
  ),
);
router.get(
  "/backups",
  action(async (req, res) =>
    res.json({ backups: await listProjectBackups(String(req.project._id)) }),
  ),
);
router.get(
  "/portability/decrypt-tool",
  action(async (_req, res) => {
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="decrypt-database-portability.mjs"',
    );
    res.sendFile(path.resolve("scripts/decrypt-database-portability.mjs"));
  }),
);
router.get(
  "/operations",
  action(async (req, res) =>
    res.json({
      operations: await listBackendOperations(String(req.project._id)),
    }),
  ),
);
router.get(
  "/operations/:id",
  action(async (req, res) =>
    res.json(
      await backendOperation(String(req.project._id), String(req.params.id)),
    ),
  ),
);
router.post(
  "/operations",
  action(async (req, res) =>
    res
      .status(202)
      .json(
        await queueBackendOperation(
          String(req.project._id),
          req.userId!,
          req.body,
          req.userProjectRole === "owner",
        ),
      ),
  ),
);
router.get(
  "/operations/:id/download",
  action(async (req, res) =>
    downloadBackendExport(
      String(req.project._id),
      String(req.params.id),
      res,
      req.userProjectRole === "owner",
    ),
  ),
);
router.post(
  "/backups",
  action(async (req, res) => {
    await requireProjectBackend(String(req.project._id));
    res.status(202).json(
      await queueBackendOperation(String(req.project._id), req.userId!, {
        kind: "backup",
        id: req.body?.id ?? randomUUID(),
      }),
    );
  }),
);
router.post(
  "/backups/:backupId/restore",
  action(async (req, res) =>
    res.status(202).json(
      await queueBackendOperation(String(req.project._id), req.userId!, {
        kind: "restore",
        id: req.body?.id,
        backupId: String(req.params.backupId),
        expectedRevision: req.body?.expectedRevision,
        confirmed: req.body?.confirmed,
      }),
    ),
  ),
);
router.get(
  "/export",
  action(async (req, res) =>
    res.json(await exportProjectData(String(req.project._id))),
  ),
);
router.get(
  "/tables/:table/rows",
  action(async (req, res) => {
    const projectId = String(req.project._id);
    await requireProjectBackend(projectId);
    res.json(
      await readGrid(projectId, String(req.params.table), readGridRequest(req)),
    );
  }),
);
function readGridRequest(req: express.Request): GridRequest {
  if (typeof req.query.query === "string") {
    if (req.query.query.length > 12000)
      throw new AppDatabaseError("Table controls are too large.");
    try {
      return JSON.parse(req.query.query);
    } catch {
      throw new AppDatabaseError("Invalid table controls.");
    }
  }
  return {
    page: Number(req.query.page || 1),
    perPage: Number(req.query.perPage || 50),
  };
}
router.post(
  "/tables/:table/export",
  action(async (req, res) => {
    await requireProjectBackend(String(req.project._id));
    res.json(
      await exportGrid(
        String(req.project._id),
        String(req.params.table),
        req.body || {},
      ),
    );
  }),
);
router.post(
  "/tables/:table/bulk-delete",
  action(async (req, res) => {
    const projectId = String(req.project._id);
    await requireProjectBackend(projectId);
    await assertDatabaseVerified(projectId);
    const table = appIdentifier(req.params.table),
      ids = req.body?.ids,
      key = req.headers["idempotency-key"];
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 100 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) ||
      typeof key !== "string" ||
      !/^[\w-]{16,80}$/.test(key)
    )
      throw new AppDatabaseError(
        "Choose up to 100 distinct record IDs and an operation identity.",
      );
    res.json(
      await executeAppSql(
        projectId,
        {
          sql: `DELETE FROM app.${q(table)} WHERE id IN (${ids.map((_, index) => `$${index + 1}`).join(",")}) RETURNING id`,
          parameters: ids,
          expectedAffectedRows: ids.length,
        },
        "write",
        req.userId!,
        `ui:${req.userId}:${key}`,
      ),
    );
  }),
);
router.post(
  "/tables/:table/rows",
  action(async (req, res) => {
    const projectId = String(req.project._id);
    await requireProjectBackend(projectId);
    const schema = await assertDatabaseVerified(projectId);
    const table = schema.tables.find(
      (table) => table.name === appIdentifier(req.params.table),
    );
    if (!table) throw new AppDatabaseError("Table not found.");
    const input = req.body?.values;
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      !Object.keys(input).length
    )
      throw new AppDatabaseError("Provide row values.");
    const entries = Object.entries(input);
    if (
      entries.some(
        ([key]) =>
          ["id", "created_at"].includes(key) ||
          !table.columns.some((column) => column.name === key),
      )
    )
      throw new AppDatabaseError("Choose writable table fields.");
    const id = req.headers["idempotency-key"];
    if (typeof id !== "string" || !/^[\w-]{16,80}$/.test(id))
      throw new AppDatabaseError("A row operation ID is required.");
    res.json(
      await executeAppSql(
        projectId,
        {
          sql: `INSERT INTO app.${q(table.name)}(${entries.map(([key]) => q(key)).join(",")}) VALUES(${entries.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
          parameters: entries.map(([key, value]) =>
            value !== null &&
            table.columns.find((column) => column.name === key)?.type ===
              "jsonb"
              ? JSON.stringify(value)
              : value,
          ),
          expectedAffectedRows: 1,
        },
        "write",
        req.userId!,
        `ui:${req.userId}:${id}`,
      ),
    );
  }),
);
router.patch(
  "/tables/:table/rows/:rowId",
  action(async (req, res) => {
    const projectId = String(req.project._id);
    await requireProjectBackend(projectId);
    const schema = await assertDatabaseVerified(projectId);
    const table = schema.tables.find(
      (table) => table.name === appIdentifier(req.params.table),
    );
    if (!table) throw new AppDatabaseError("Table not found.");
    const input = req.body?.values;
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      !Object.keys(input).length
    )
      throw new AppDatabaseError("Provide row values.");
    const entries = Object.entries(input);
    if (
      entries.some(
        ([key]) =>
          ["id", "created_at", "user_id"].includes(key) ||
          !table.columns.some((column) => column.name === key),
      )
    )
      throw new AppDatabaseError(
        "Choose writable table fields. Ownership cannot be reassigned here.",
      );
    const id = req.headers["idempotency-key"];
    if (typeof id !== "string" || !/^[\w-]{16,80}$/.test(id))
      throw new AppDatabaseError("A row operation ID is required.");
    const previous = req.body.expected;
    const expectedVersion = req.body.expectedVersion;
    if (
      expectedVersion !== undefined &&
      (typeof expectedVersion !== "string" ||
        !/^\d{1,10}$/.test(expectedVersion))
    )
      throw new AppDatabaseError("Invalid record version. Refresh the grid.");
    if (
      previous !== undefined &&
      (!previous ||
        typeof previous !== "object" ||
        Array.isArray(previous) ||
        Object.keys(previous).length > 35 ||
        Object.keys(previous).some(
          (key) => !table.columns.some((column) => column.name === key),
        ))
    )
      throw new AppDatabaseError("Invalid previous record values.");
    const expectedEntries = Object.entries(previous || {});
    const parameters: unknown[] = [
      ...entries.map(([key, value]) =>
        value !== null &&
        table.columns.find((column) => column.name === key)?.type === "jsonb"
          ? JSON.stringify(value)
          : value,
      ),
      req.params.rowId,
    ];
    const conditions =
      expectedVersion !== undefined
        ? []
        : expectedEntries.map(([key, value]) => {
            parameters.push(
              value !== null &&
                table.columns.find((column) => column.name === key)?.type ===
                  "jsonb"
                ? JSON.stringify(value)
                : value,
            );
            // pgsql-ast-parser does not implement IS NOT DISTINCT FROM. This equivalent
            // predicate preserves NULL-safe optimistic comparison through the same
            // parser/parameterized execution path used for every management write.
            return `(${q(key)}=$${parameters.length} OR (${q(key)} IS NULL AND $${parameters.length} IS NULL))`;
          });
    if (expectedVersion !== undefined) {
      parameters.push(expectedVersion);
      conditions.push(`xmin::text=$${parameters.length}`);
    }
    try {
      res.json(
        await executeAppSql(
          projectId,
          {
            sql: `UPDATE app.${q(table.name)} SET ${entries.map(([key], i) => `${q(key)}=$${i + 1}`).join(",")} WHERE id=$${entries.length + 1}${conditions.length ? ` AND ${conditions.join(" AND ")}` : ""} RETURNING *`,
            parameters,
            expectedAffectedRows: 1,
          },
          "write",
          req.userId!,
          `ui:${req.userId}:${id}`,
        ),
      );
    } catch (error) {
      if (
        expectedVersion !== undefined &&
        error instanceof AppDatabaseError &&
        error.code === "APP_DATABASE_ROW_MISMATCH"
      )
        throw new AppDatabaseError(
          "This record changed or is no longer available. Refresh before saving.",
          "APP_DATABASE_ROW_CONFLICT",
          409,
        );
      throw error;
    }
  }),
);
router.delete(
  "/tables/:table/rows/:rowId",
  action(async (req, res) => {
    const projectId = String(req.project._id);
    await requireProjectBackend(projectId);
    await assertDatabaseVerified(projectId);
    const table = appIdentifier(req.params.table),
      id = req.headers["idempotency-key"];
    if (typeof id !== "string" || !/^[\w-]{16,80}$/.test(id))
      throw new AppDatabaseError("A row operation ID is required.");
    res.json(
      await executeAppSql(
        projectId,
        {
          sql: `DELETE FROM app.${q(table)} WHERE id=$1 RETURNING id`,
          parameters: [req.params.rowId],
          expectedAffectedRows: 1,
        },
        "write",
        req.userId!,
        `ui:${req.userId}:${id}`,
      ),
    );
  }),
);
export default router;
