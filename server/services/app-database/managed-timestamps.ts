import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { AppDatabaseTableInput } from "../../../src/types/app-database.js";
import { quoteIdentifier as q } from "./config.js";

export const managedTimestampName = (table: string) =>
  `bump_touch_${createHash("sha256").update(table).digest("hex").slice(0, 24)}`;
const body = (table: AppDatabaseTableInput) =>
  `BEGIN ${table.columns
    .filter((c) => c.onUpdate)
    .map((c) => `NEW.${q(c.name)} := statement_timestamp();`)
    .join(" ")} RETURN NEW; END;`;

/** Fixed invoker-rights code only. The agent cannot supply a function body. */
export async function installManagedTimestamps(
  client: PoolClient,
  table: AppDatabaseTableInput,
) {
  if (!table.columns.some((c) => c.onUpdate)) return;
  const name = managedTimestampName(table.name);
  await client.query(
    `CREATE OR REPLACE FUNCTION bump_internal.${q(name)}() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $bump$${body(table)}$bump$`,
  );
  await client.query(
    `REVOKE ALL ON FUNCTION bump_internal.${q(name)}() FROM PUBLIC`,
  );
  await client.query(
    `DROP TRIGGER IF EXISTS ${q(name)} ON app.${q(table.name)}`,
  );
  await client.query(
    `CREATE TRIGGER ${q(name)} BEFORE UPDATE ON app.${q(table.name)} FOR EACH ROW EXECUTE FUNCTION bump_internal.${q(name)}()`,
  );
}

export async function managedTimestampsVerified(
  client: PoolClient,
  table: AppDatabaseTableInput,
  owner: string,
) {
  const triggers = (
    await client.query(
      `SELECT t.tgname,t.tgtype,t.tgenabled,t.tgnargs,t.tgqual IS NULL AS no_condition,t.tgconstraint=0 AS no_constraint,t.tgparentid=0 AS no_parent,
    p.proname,p.prosrc,p.prosecdef,p.provolatile,p.proconfig,p.pronargs,p.prorettype='pg_catalog.trigger'::regtype AS trigger_return,l.lanname,n.nspname,r.rolname AS owner
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner JOIN pg_language l ON l.oid=p.prolang
    WHERE t.tgrelid=$1::regclass AND NOT t.tgisinternal`,
      [`app.${table.name}`],
    )
  ).rows;
  if (!table.columns.some((c) => c.onUpdate)) return triggers.length === 0;
  const t = triggers[0],
    name = managedTimestampName(table.name);
  return (
    triggers.length === 1 &&
    t.tgname === name &&
    t.tgtype === 19 &&
    t.tgenabled === "O" &&
    t.tgnargs === 0 &&
    t.no_condition &&
    t.no_constraint &&
    t.no_parent &&
    t.proname === name &&
    t.nspname === "bump_internal" &&
    t.owner === owner &&
    t.prosrc === body(table) &&
    !t.prosecdef &&
    t.provolatile === "v" &&
    t.pronargs === 0 &&
    t.trigger_return &&
    t.lanname === "plpgsql" &&
    t.proconfig?.length === 1 &&
    t.proconfig[0] === "search_path=pg_catalog"
  );
}
