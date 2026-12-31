import type { PoolClient } from "pg";
import { AppDatabaseError, quoteIdentifier as q } from "./config.js";
import { projectNames } from "./config.js";
import { withProjectTransaction } from "./postgres.js";
import { accountDeletion } from "./column-rules.js";
import type { AppDatabaseTableInput } from "../../../src/types/app-database.js";
import Cursor from "pg-cursor";
export async function assertAccountDeletionAllowed(
  projectId: string,
  userId: string,
) {
  await withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      const definitions = (
        await client.query("SELECT definition FROM bump_internal.tables")
      ).rows.map((r) => r.definition) as AppDatabaseTableInput[];
      await client.query(
        `SET LOCAL ROLE ${q(projectNames(projectId).manager)}`,
      );
      for (const table of definitions.filter((t) => !t.viewOf))
        for (const column of table.columns.filter(
          (c) => c.accountReference && accountDeletion(c) === "restrict",
        )) {
          if (
            (
              await client.query(
                `SELECT 1 FROM app.${q(table.name)} WHERE ${q(column.name)}=$1 LIMIT 1`,
                [userId],
              )
            ).rowCount
          )
            throw new AppDatabaseError(
              `Account deletion is blocked by required references in ${table.name}.${column.name}. Preserve the account, suspend access, or explicitly reconcile the records first.`,
              "APP_AUTH_ACCOUNT_REFERENCED",
              409,
            );
        }
    },
    undefined,
    true,
  );
}
export function assertPreservedTableRelationships(
  current: AppDatabaseTableInput[],
  saved: AppDatabaseTableInput[],
) {
  const names = new Set(saved.map((t) => t.name));
  for (const table of current.filter((t) => !t.viewOf && !names.has(t.name)))
    if (
      table.columns.some((c) => c.references && names.has(c.references.table))
    )
      throw new AppDatabaseError(
        `Newer table ${table.name} references records replaced by this recovery point. Reconcile those relationships before restoring; the live database has not been replaced.`,
        "APP_DATABASE_RECOVERY_INCOMPATIBLE",
        409,
      );
}
export async function assertAccountRecoveryCompatible(
  projectId: string,
  stageId: string,
  current: AppDatabaseTableInput[],
  saved: AppDatabaseTableInput[],
) {
  const savedNames = new Set(saved.map((t) => t.name));
  const preserved = current.filter((t) => !t.viewOf && !savedNames.has(t.name));
  await withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      await client.query(
        `SET LOCAL ROLE ${q(projectNames(projectId).manager)}`,
      );
      for (const table of preserved)
        for (const column of table.columns.filter(
          (c) => c.accountReference && accountDeletion(c) === "restrict",
        )) {
          const cursor = client.query(
            new Cursor(
              `SELECT DISTINCT ${q(column.name)} AS id FROM app.${q(table.name)} WHERE ${q(column.name)} IS NOT NULL ORDER BY ${q(column.name)}`,
            ),
          );
          try {
            while (true) {
              const rows = await cursor.read(256);
              if (!rows.length) break;
              const existing = await withProjectTransaction(
                stageId,
                "owner",
                async (stage) =>
                  (
                    await stage.query(
                      "SELECT id FROM auth.users WHERE id=ANY($1::text[])",
                      [rows.map((r) => r.id)],
                    )
                  ).rows,
                undefined,
                true,
              );
              const ids = new Set(existing.map((r) => r.id));
              if (rows.some((r) => !ids.has(r.id)))
                throw new AppDatabaseError(
                  `Required account links in ${table.name}.${column.name} refer to accounts absent from this recovery point. Reconcile them or choose a newer point; live data has not been replaced.`,
                  "APP_DATABASE_RECOVERY_INCOMPATIBLE",
                  409,
                );
            }
          } finally {
            await cursor.close();
          }
        }
    },
    undefined,
    true,
    "REPEATABLE READ",
  );
}
/** Caller holds the exclusive, drained recovery transaction as owner. Keep existing IDs so newer app tables retain valid links. */
export async function prepareAccountRecovery(client: PoolClient) {
  await client.query(
    "CREATE TEMP TABLE bump_restore_user_ids(id text PRIMARY KEY) ON COMMIT DROP",
  );
  await client.query(
    "DELETE FROM auth.sessions; DELETE FROM auth.requests; DELETE FROM auth.settings",
  );
  // Free unique email/provider identities before swaps/upserts, atomically and while the backend is fenced.
  await client.query(
    "UPDATE auth.users SET data=data - ARRAY['email','googleSubject','bumpSubject','appleSubject','microsoftSubject']::text[]",
  );
}
export async function restoreAccountRecord(
  client: PoolClient,
  table: string,
  record: any,
  sourceProjectId: string,
) {
  if (
    !["users", "settings"].includes(table) ||
    !/^[a-f0-9]{24}$/.test(record?.id) ||
    String(record?.data?._id) !== record?.id ||
    String(record?.data?.projectId) !== sourceProjectId
  )
    throw new AppDatabaseError("Backup account identity mismatch.");
  if (table === "users") {
    await client.query(
      "INSERT INTO pg_temp.bump_restore_user_ids(id) VALUES($1)",
      [record.id],
    );
    await client.query(
      "INSERT INTO auth.users(id,data) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,updated_at=now()",
      [record.id, record.data],
    );
  } else
    await client.query(`INSERT INTO auth.${q(table)}(id,data) VALUES($1,$2)`, [
      record.id,
      record.data,
    ]);
}
export async function finishAccountRecovery(client: PoolClient) {
  // ON DELETE SET NULL now affects only accounts absent from the recovery point.
  await client.query(
    "DELETE FROM auth.users u WHERE NOT EXISTS(SELECT 1 FROM pg_temp.bump_restore_user_ids saved WHERE saved.id=u.id)",
  );
}
