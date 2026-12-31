import { randomUUID } from "node:crypto";
import { withProjectTransaction } from "./postgres.js";
import { AppDatabaseError } from "./config.js";
import { planDatabaseAccess } from "./access.js";
import { verifyDatabaseReview } from "./reviews.js";
import { applyDatabaseMigration } from "./schema.js";

const shortId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    value,
  );
/** The model copies a short handle; signed authority and exact definitions stay server-side. */
export async function storeAccessPlan(
  projectId: string,
  actor: string,
  plan: ReturnType<typeof planDatabaseAccess>,
) {
  const details = verifyDatabaseReview(
    plan.planId,
    projectId,
    actor,
    "access-plan",
  );
  const id = randomUUID();
  await withProjectTransaction(projectId, "owner", async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 913))",
      [projectId + ":access-plans"],
    );
    await client.query(
      "CREATE TABLE IF NOT EXISTS bump_internal.access_plans(id uuid PRIMARY KEY, actor text NOT NULL, token text NOT NULL, tables jsonb NOT NULL, revision integer NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now())",
    );
    await client.query(
      "DELETE FROM bump_internal.access_plans WHERE expires_at<=now()",
    );
    await client.query(
      "INSERT INTO bump_internal.access_plans(id,actor,token,tables,revision,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes')",
      [
        id,
        actor,
        plan.planId,
        JSON.stringify(plan.tables),
        details.expectedRevision,
      ],
    );
    await client.query(
      "DELETE FROM bump_internal.access_plans WHERE id IN (SELECT id FROM bump_internal.access_plans ORDER BY created_at DESC,id DESC OFFSET 16)",
    );
  });
  return {
    ...plan,
    planId: id,
    instructions: [
      "Apply this exact saved plan with apply_app_database_migration({planId:'" +
        id +
        "'}). Do not copy a signed token, repeat table definitions or invent a different ID. The server keeps the reviewed schema and authorization for five minutes.",
      ...plan.instructions,
    ],
  };
}

export async function applyReviewedDatabaseMigration(
  projectId: string,
  actor: string,
  input: { planId: unknown; tables?: unknown; expectedRevision?: number },
  backendEpoch?: number,
) {
  let token = input.planId,
    tables = input.tables,
    revision = input.expectedRevision;
  if (shortId(input.planId)) {
    const saved = await withProjectTransaction(
      projectId,
      "owner",
      async (client) => {
        if (
          !(
            await client.query(
              "SELECT to_regclass('bump_internal.access_plans') AS relation",
            )
          ).rows[0].relation
        )
          return null;
        return (
          await client.query(
            "SELECT token,tables,revision FROM bump_internal.access_plans WHERE id=$1 AND actor=$2 AND expires_at>now()",
            [input.planId, actor],
          )
        ).rows[0];
      },
      undefined,
      true,
    );
    if (!saved)
      throw new AppDatabaseError(
        "Access plan is missing, expired or belongs to another project/account. Create a new plan and pass its returned planId alone.",
        "APP_DATABASE_REVIEW_REQUIRED",
        409,
      );
    token = saved.token;
    tables ??= saved.tables;
    if (revision !== undefined && revision !== saved.revision)
      throw new AppDatabaseError(
        "The supplied revision does not match the saved plan. Pass planId alone or inspect and plan again.",
        "APP_DATABASE_ACCESS_PLAN_CHANGED",
        409,
      );
    revision = saved.revision;
  }
  if (!tables || revision === undefined || typeof token !== "string")
    throw new AppDatabaseError(
      "Pass the short planId returned by plan_app_database_access. Legacy signed plans also require their exact tables and expectedRevision.",
    );
  return applyDatabaseMigration(projectId, tables, revision, {
    planId: token,
    actor,
    ...(backendEpoch !== undefined ? { backendEpoch } : {}),
  });
}
