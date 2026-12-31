import { Client, Pool, type PoolClient, type PoolConfig } from "pg";
import Cursor from "pg-cursor";
import { initializeDatabaseHours } from "./uptime.js";
import { Connector, IpAddressTypes } from "@google-cloud/cloud-sql-connector";
import { createHash, randomUUID } from "node:crypto";
import type { AppDatabaseQueryResult } from "../../../src/types/app-database.js";
import {
  AppDatabaseError,
  databaseConfig,
  projectNames,
  quoteIdentifier as q,
  rolePassword,
} from "./config.js";
import { validateAppSql, sqlParameters } from "./sql.js";

type Purpose = "runtime" | "manager" | "auth" | "owner";
const pools = new Map<string, Pool>();
let admin: Pool | undefined;
let connector: Connector | undefined,
  connectorOptions: PoolConfig = {},
  connectorInitialization: Promise<void> | undefined;
export async function initializeDatabaseConnector() {
  if (!process.env.BUMP_DATABASE_INSTANCE) return;
  const config = databaseConfig();
  if (
    config.environment === "local" ||
    process.env.BUMP_DATABASE_INSTANCE !==
      `${process.env.GCP_PROJECT_ID}:us-central1:bumpai-${config.environment}-app-db`
  )
    throw new AppDatabaseError(
      "Cloud SQL instance environment mismatch.",
      "APP_DATABASE_ENVIRONMENT",
      503,
    );
  if (!connectorInitialization)
    connectorInitialization = (async () => {
      connector ||= new Connector();
      connectorOptions = await connector.getOptions({
        instanceConnectionName: process.env.BUMP_DATABASE_INSTANCE!,
        ipType: IpAddressTypes.PRIVATE,
      });
    })().catch((error) => {
      connectorInitialization = undefined;
      throw error;
    });
  return connectorInitialization;
}
let checkedOut = 0;
const MAX_ACTIVE = process.env.BUMPAI_ENVIRONMENT === "prod" ? 32 : 16;
function options(database?: string, role?: string): PoolConfig {
  const { url } = databaseConfig();
  if (database) url.pathname = `/${database}`;
  if (role) {
    url.username = role;
    url.password = rolePassword(role);
  }
  return {
    ...connectorOptions,
    connectionString: url.toString(),
    max: database ? 1 : 2,
    min: 0,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
    maxLifetimeSeconds: 300,
  };
}
export async function createDatabaseControlClient() {
  await initializeDatabaseConnector();
  return new Client(options());
}
function adminPool() {
  if (!admin) {
    admin = new Pool(options());
    admin.on("error", () => {});
  }
  return admin;
}
// Query the control database once for the whole instance. This does not open a
// connection to any tenant database or refresh a tenant's idle timer.
export async function projectConnectionCounts() {
  await initializeDatabaseConnector();
  const prefix = databaseConfig().namespace + '_';
  const { rows } = await adminPool().query<{
    project: string; connections: number; active: number | null;
  }>(`SELECT substr(datname, length($1) + 1) AS project, count(*)::int AS connections,
      CASE WHEN count(state) = count(*) THEN count(*) FILTER (WHERE state = 'active')::int END AS active
    FROM pg_catalog.pg_stat_activity WHERE starts_with(datname, $1) AND backend_type = 'client backend'
    GROUP BY datname`, [prefix]);
  return rows.filter(row => /^[a-f0-9]{24}$/.test(row.project));
}
// Measure from the control connection, including when a project is paused.
export async function projectDiskSizes(projectIds: string[]) {
  await initializeDatabaseConnector();
  const databases = projectIds.map(id => projectNames(id).database);
  const { rows } = await adminPool().query<{ datname: string; bytes: string }>(
    `SELECT datname, pg_catalog.pg_database_size(oid)::text AS bytes
     FROM pg_catalog.pg_database WHERE datname = ANY($1::name[])`, [databases],
  );
  return new Map(rows.map(row => [row.datname, Number(row.bytes)]));
}

const transactionRoles = new Set<string>();
/** Owner already controls this database; runtime inherits no extra privileges. */
export async function enableRuntimeTransactions(projectId: string) {
  await initializeDatabaseConnector();
  const names = projectNames(projectId);
  if (transactionRoles.has(names.database)) return;
  await adminPool().query(
    `GRANT ${q(names.runtime)}, ${q(names.manager)} TO ${q(names.owner)}`,
  );
  transactionRoles.add(names.database);
}
function poolFor(projectId: string, purpose: Purpose) {
  const names = projectNames(projectId),
    key = `${names.database}:${purpose}`;
  let pool = pools.get(key);
  if (!pool) {
    // No per-project permanent floor. Evict only wholly idle pools and preserve active requests.
    if (pools.size >= MAX_ACTIVE) {
      const idle = [...pools].find(
        ([, entry]) =>
          entry.totalCount === entry.idleCount && entry.waitingCount === 0,
      );
      if (!idle)
        throw new AppDatabaseError(
          "Database capacity is busy. Try again shortly.",
          "APP_DATABASE_BUSY",
          503,
        );
      pools.delete(idle[0]);
      void idle[1].end();
    }
    pool = new Pool(
      options(names.database, purpose === "owner" ? undefined : names[purpose]),
    );
    pool.on("error", () => {});
    pools.set(key, pool);
  }
  return pool;
}
export async function withProjectTransaction<T>(
  projectId: string,
  purpose: Purpose,
  action: (client: PoolClient) => Promise<T>,
  identity?: { id: string; kind?: string },
  readOnly = false,
  isolation: "READ COMMITTED" | "REPEATABLE READ" = "READ COMMITTED",
  lifecycleLock: "shared" | "exclusive" = "shared",
): Promise<T> {
  await initializeDatabaseConnector();
  if (checkedOut >= MAX_ACTIVE)
    throw new AppDatabaseError(
      "Database capacity is busy. Try again shortly.",
      "APP_DATABASE_BUSY",
      503,
    );
  checkedOut++;
  let client: PoolClient | undefined,
    broken = false;
  try {
    client = await poolFor(projectId, purpose).connect();
    await client.query(
      `BEGIN ISOLATION LEVEL ${isolation}${readOnly ? " READ ONLY" : ""}`,
    );
    await client.query(
      "SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '2s'; SET LOCAL idle_in_transaction_session_timeout = '10s'; SET LOCAL standard_conforming_strings = on; SET LOCAL search_path = app, pg_catalog",
    );
    if (purpose === "owner")
      await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).owner)}`);
    await client.query(
      "SELECT set_config('bump.user_id', $1, true), set_config('bump.user_kind', $2, true)",
      [identity?.id || "", identity?.kind || "anonymous"],
    );
    if (lifecycleLock === "exclusive" && purpose !== "owner")
      throw new Error("Lifecycle locks require the trusted owner service.");
    await client.query(
      `SELECT ${lifecycleLock === "exclusive" ? "pg_advisory_xact_lock" : "pg_advisory_xact_lock_shared"}(hashtextextended($1, 912))`,
      [projectNames(projectId).database],
    );
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true;
      }
    }
    throw error;
  } finally {
    client?.release(broken);
    checkedOut--;
  }
}

export async function provisionProjectDatabase(
  projectId: string,
): Promise<void> {
  await initializeDatabaseConnector();
  const names = projectNames(projectId),
    control = await adminPool().connect();
  try {
    await control.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      names.database,
    ]);
    for (const purpose of ["owner", "runtime", "manager", "auth"] as const) {
      const role = names[purpose];
      const exists = await control.query(
        "SELECT 1 FROM pg_roles WHERE rolname=$1",
        [role],
      );
      if (!exists.rowCount)
        await control.query(
          `CREATE ROLE ${q(role)} ${purpose === "owner" ? "NOLOGIN" : `LOGIN PASSWORD '${rolePassword(role)}'`} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS CONNECTION LIMIT 12`,
        );
    }
    const login = (await control.query("SELECT current_user AS name")).rows[0]
      .name;
    await control.query(
      `GRANT ${q(names.owner)}, ${q(names.manager)}, ${q(names.auth)} TO ${q(login)}`,
    );
    const exists = await control.query(
      "SELECT 1 FROM pg_database WHERE datname=$1",
      [names.database],
    );
    if (!exists.rowCount)
      await control.query(
        `CREATE DATABASE ${q(names.database)} OWNER ${q(names.owner)} TEMPLATE template0 ENCODING 'UTF8'`,
      );
    await control.query(
      `REVOKE ALL ON DATABASE ${q(names.database)} FROM PUBLIC`,
    );
    for (const role of [names.runtime, names.manager, names.auth])
      await control.query(
        `GRANT CONNECT ON DATABASE ${q(names.database)} TO ${q(role)}`,
      );
    // PostgreSQL databases are independent; default PUBLIC CONNECT on another project is revoked on creation too.
    await withProjectTransaction(projectId, "owner", async (client) => {
      await client.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await client.query(
        "CREATE SCHEMA IF NOT EXISTS app; CREATE SCHEMA IF NOT EXISTS auth; CREATE SCHEMA IF NOT EXISTS bump_internal",
      );
      await client.query(
        "REVOKE ALL ON SCHEMA app, auth, bump_internal FROM PUBLIC",
      );
      await client.query(
        `GRANT USAGE ON SCHEMA app TO ${q(names.runtime)}, ${q(names.manager)}; GRANT USAGE ON SCHEMA auth TO ${q(names.runtime)}, ${q(names.auth)}; GRANT USAGE ON SCHEMA bump_internal TO ${q(names.manager)}`,
      );
      await client.query(
        `CREATE OR REPLACE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('bump.user_id', true), '') $$`,
      );
      await client.query(
        `REVOKE ALL ON FUNCTION auth.uid() FROM PUBLIC; GRANT EXECUTE ON FUNCTION auth.uid() TO ${q(names.runtime)}, ${q(names.manager)}`,
      );
      await client.query(`CREATE TABLE IF NOT EXISTS bump_internal.state (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), revision integer NOT NULL DEFAULT 0, paused boolean NOT NULL DEFAULT false);
        INSERT INTO bump_internal.state(singleton) VALUES(true) ON CONFLICT DO NOTHING;
        CREATE TABLE IF NOT EXISTS bump_internal.tables (name text PRIMARY KEY, definition jsonb NOT NULL);
        CREATE TABLE IF NOT EXISTS bump_internal.migrations (id uuid PRIMARY KEY, request_hash text NOT NULL UNIQUE, revision integer NOT NULL, definition jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS bump_internal.operations (id text PRIMARY KEY, request_hash text NOT NULL, actor text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS bump_internal.audit (id uuid PRIMARY KEY, actor text NOT NULL, operation text NOT NULL, tables text[] NOT NULL, affected integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
      await client.query(
        `GRANT SELECT ON bump_internal.state, bump_internal.tables TO ${q(names.manager)}; GRANT SELECT, INSERT ON bump_internal.operations, bump_internal.audit TO ${q(names.manager)}`,
      );
      await client.query(`CREATE OR REPLACE FUNCTION auth.backend_ready() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT NOT paused FROM bump_internal.state WHERE singleton $$;
        REVOKE ALL ON FUNCTION auth.backend_ready() FROM PUBLIC; GRANT EXECUTE ON FUNCTION auth.backend_ready() TO ${q(names.runtime)}`);
      await initializeDatabaseHours(client);
      // Account documents retain existing native field/ID semantics. No auth table is granted to app/query roles.
      for (const table of ["users", "settings", "sessions", "requests"]) {
        await client.query(
          `CREATE TABLE IF NOT EXISTS auth.${q(table)} (id text PRIMARY KEY, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
        );
        await client.query(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON auth.${q(table)} TO ${q(names.auth)}`,
        );
      }
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_email ON auth.users((data->>'email')) WHERE data->>'email' IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS users_google ON auth.users((data->>'googleSubject')) WHERE data->>'googleSubject' IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS users_bump ON auth.users((data->>'bumpSubject')) WHERE data->>'bumpSubject' IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS users_apple ON auth.users((data->>'appleSubject')) WHERE data->>'appleSubject' IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS users_microsoft ON auth.users((data->>'microsoftSubject')) WHERE data->>'microsoftSubject' IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS settings_project ON auth.settings((data->>'projectId'));
        CREATE UNIQUE INDEX IF NOT EXISTS sessions_token ON auth.sessions((data->>'tokenHash'));
        CREATE UNIQUE INDEX IF NOT EXISTS requests_token ON auth.requests((data->>'tokenHash'))`);
    });
  } finally {
    try {
      await control.query(
        "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
        [names.database],
      );
    } finally {
      control.release();
    }
  }
}

export async function executeAppSql(
  projectId: string,
  input: {
    sql: unknown;
    parameters?: unknown;
    expectedAffectedRows?: number;
    expectedSchemaRevision?: number;
  },
  mode: "read" | "write",
  actor: string,
  operationId?: string,
  execution?: {
    start: (client: PoolClient) => Promise<void>;
    checkpoint: () => Promise<void>;
  },
): Promise<AppDatabaseQueryResult> {
  const parsed = validateAppSql(input.sql, mode),
    parameters = sqlParameters(input.parameters);
  await (await import("./schema.js")).assertDatabaseVerified(projectId);
  const expected = input.expectedAffectedRows;
  if (
    mode === "write" &&
    (!Number.isInteger(expected) ||
      expected! < 0 ||
      expected! > 100 ||
      !operationId ||
      operationId.length > 160)
  )
    throw new AppDatabaseError(
      "Writes require expectedAffectedRows (0–100) and a trusted operation identity.",
    );
  const hash = createHash("sha256")
    .update(JSON.stringify({ sql: parsed.sql, parameters, expected, actor }))
    .digest("hex");
  return withProjectTransaction(
    projectId,
    "manager",
    async (client) => {
      await execution?.start(client);
      const state = (
        await client.query("SELECT paused,revision FROM bump_internal.state")
      ).rows[0];
      if (
        input.expectedSchemaRevision !== undefined &&
        state.revision !== input.expectedSchemaRevision
      )
        throw new AppDatabaseError(
          "The schema changed after review. Review again.",
          "APP_DATABASE_REVIEW_REQUIRED",
          409,
        );
      if (state.paused)
        throw new AppDatabaseError(
          "This project backend is paused.",
          "APP_DATABASE_PAUSED",
          409,
        );
      if (mode === "write") {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [operationId],
        );
        const prior = (
          await client.query(
            "SELECT request_hash,result FROM bump_internal.operations WHERE id=$1",
            [operationId],
          )
        ).rows[0];
        if (prior) {
          if (prior.request_hash !== hash)
            throw new AppDatabaseError(
              "This operation identity was already used for a different write.",
              "APP_DATABASE_CONFLICT",
              409,
            );
          return prior.result;
        }
      }
      for (const table of parsed.tables) {
        const definition = (
          await client.query(
            "SELECT definition FROM bump_internal.tables WHERE name=$1",
            [table],
          )
        ).rows[0]?.definition;
        if (!definition)
          throw new AppDatabaseError(
            `Inspect the schema: ${table} is not a managed application table.`,
          );
        if (mode === "write" && definition.viewOf)
          throw new AppDatabaseError(
            "Views are read-only. Change records in the source table.",
          );
      }
      const sql =
        mode === "read"
          ? `SELECT * FROM (${parsed.sql.replace(/;\s*$/, "")}) AS bump_query LIMIT 201`
          : parsed.sql;
      // A Stop request may arrive while the trusted schema checks run, before
      // the cursor has entered Execute and can receive PostgreSQL cancellation.
      await execution?.checkpoint();
      const result = await boundedQuery(
        client,
        sql,
        parameters,
        mode === "write" ? 100 : 201,
        262_144,
        mode === "write" ? 101 : 1,
      );
      await execution?.checkpoint();
      if (mode === "write" && result.rowCount !== expected)
        throw new AppDatabaseError(
          `Expected ${expected} affected rows; found ${result.rowCount}. The write was rolled back.`,
          "APP_DATABASE_ROW_MISMATCH",
          409,
        );
      const response: AppDatabaseQueryResult = {
        rows: result.rows.slice(0, 200),
        columns: result.fields.map((field) => field.name),
        rowCount:
          mode === "read"
            ? Math.min(result.rows.length, 200)
            : result.rowCount || 0,
        truncated: result.rows.length > 200,
      };
      if (Buffer.byteLength(JSON.stringify(response)) > 262_144)
        throw new AppDatabaseError(
          "Query result exceeds 256 KB. Select fewer columns or records.",
        );
      if (mode === "write") {
        await client.query(
          "INSERT INTO bump_internal.operations(id,request_hash,actor,result) VALUES($1,$2,$3,$4)",
          [operationId, hash, actor, response],
        );
        await client.query(
          "INSERT INTO bump_internal.audit(id,actor,operation,tables,affected) VALUES($1,$2,$3,$4,$5)",
          [randomUUID(), actor, "sql-write", parsed.tables, response.rowCount],
        );
      }
      return response;
    },
    undefined,
    mode === "read",
  );
}
// Stream one row at a time: a large result must not first accumulate in the API heap.
// PostgreSQL still bounds execution with statement_timeout; closing also cancels the portal.
export async function boundedQuery(
  client: PoolClient,
  sql: string,
  parameters: unknown[] = [],
  maxRows = 201,
  maxBytes = 262_144,
  batchSize = 1,
) {
  const cursor = client.query(new Cursor(sql, parameters));
  const rows: any[] = [];
  let bytes = 0,
    fields: Array<{ name: string }> = [],
    rowCount: number | null = null;
  try {
    while (true) {
      const batch = await new Promise<{ rows: any[]; result: any }>(
        (resolve, reject) =>
          cursor.read(batchSize, (error, rows, result) =>
            error ? reject(error) : resolve({ rows, result }),
          ),
      );
      if (batch.result) {
        fields = batch.result.fields;
        rowCount = batch.result.rowCount;
      }
      for (const row of batch.rows) {
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (bytes > maxBytes || rows.length >= maxRows)
          throw new AppDatabaseError(
            "Query result exceeds its record or 256 KB limit. Select fewer columns or records.",
          );
        rows.push(row);
      }
      // DML fetches its entire permitted result in one Execute. A second portal
      // Execute changes PostgreSQL's command count, so it must never be used for DML.
      if (batch.rows.length < batchSize) break;
    }
    return { rows, fields, rowCount };
  } finally {
    await cursor.close();
  }
}
export async function closeDatabasePools() {
  const entries = [...pools.values(), ...(admin ? [admin] : [])];
  pools.clear();
  admin = undefined;
  await Promise.all(entries.map((pool) => pool.end()));
  connector?.close();
  connector = undefined;
  connectorOptions = {};
  connectorInitialization = undefined;
}
export async function closeProjectDatabasePools(projectId: string) {
  transactionRoles.delete(projectNames(projectId).database);
  const prefix = `${projectNames(projectId).database}:`;
  const entries = [...pools].filter(([key]) => key.startsWith(prefix));
  for (const [key] of entries) pools.delete(key);
  await Promise.all(entries.map(([, pool]) => pool.end()));
}
