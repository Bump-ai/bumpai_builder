import { createHash, randomUUID } from "node:crypto";
import type {
  SupabaseDataAccessMode,
  SupabaseDataColumn,
  SupabaseDataColumnInput,
  SupabaseDataColumnType,
  SupabaseDataMutationResponse,
  SupabaseDataRowsResponse,
  SupabaseDataSchema,
  SupabaseDataTable,
  SupabaseDataTableInput,
  SupabaseSecurityCatalog,
} from "../../../src/types/supabase-data.js";
import { SupabaseError } from "./policy.js";
import { parseSupabaseExampleImport, supabaseExampleRowId, type SupabaseExampleImportResult } from './SupabaseExampleImport.js';

export const SUPABASE_DATA_PAGE_SIZE = 50;
const MAX_COLUMNS = 32;
const MAX_TABLES = 50;
const MAX_VALUE_BYTES = 16_384;
const MAX_ROW_BYTES = 65_536;
const types: Record<SupabaseDataColumnType, string> = {
  text: "text",
  number: "double precision",
  boolean: "boolean",
  uuid: "uuid",
  timestamp: "timestamp with time zone",
  json: "jsonb",
};
const reserved = new Set(["id", "created_at", "user_id"]);
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (message: string) =>
  new SupabaseError(message, "SUPABASE_INVALID_DATA", 400);
const changed = () =>
  new SupabaseError(
    "This table’s schema or access policies changed outside Bump. Restore the managed configuration before editing it.",
    "SUPABASE_DATA_POLICY_CHANGED",
    409,
  );
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)),
  );
}
function exactKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function name(value: unknown, label = "table"): string {
  if (
    typeof value !== "string" ||
    !/^[a-z][a-z0-9_]{0,31}$/.test(value) ||
    value.startsWith("pg_") ||
    value.startsWith("bump_")
  )
    throw invalid(
      `Use a ${label} name of 1–32 lowercase letters, numbers or underscores, starting with a letter.`,
    );
  return value;
}
/** Identifiers only enter SQL after the restrictive name/project validation. */
const identifier = (value: string) => `"${value}"`;
/** DDL cannot bind identifiers or COMMENT values. This quote is used only for validated metadata, never row values. */
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

export function parseDataColumnInputs(
  input: unknown,
): SupabaseDataColumnInput[] {
  if (!Array.isArray(input) || input.length > MAX_COLUMNS)
    throw invalid(`Use at most ${MAX_COLUMNS} columns.`);
  const seen = new Set<string>();
  return input.map((value) => {
    if (!record(value) || !exactKeys(value, ["name", "type", "nullable"]))
      throw invalid(
        "Provide a column name, supported type and nullable setting.",
      );
    const columnName = name(value.name, "column");
    if (reserved.has(columnName) || seen.has(columnName))
      throw invalid(
        "Column names must be unique; id, created_at and user_id are supplied by Bump.",
      );
    seen.add(columnName);
    if (
      typeof value.type !== "string" ||
      !Object.hasOwn(types, value.type) ||
      typeof value.nullable !== "boolean"
    )
      throw invalid("Choose a supported column type and nullable setting.");
    return {
      name: columnName,
      type: value.type as SupabaseDataColumnType,
      nullable: value.nullable,
    };
  });
}

export function parseDataTableInput(input: unknown): SupabaseDataTableInput {
  if (
    !record(input) ||
    !exactKeys(input, ["name", "accessMode", "columns"]) ||
    !["private", "public_read"].includes(String(input.accessMode))
  )
    throw invalid("Provide a table name, access mode and columns.");
  return {
    name: name(input.name),
    accessMode: input.accessMode as SupabaseDataAccessMode,
    columns: parseDataColumnInputs(input.columns),
  };
}

type Query = (
  sql: string,
  parameters?: unknown[],
  readOnly?: boolean,
) => Promise<Record<string, unknown>[]>;
interface Marker extends SupabaseDataTableInput {
  version: 1;
  projectId: string;
}
interface Catalog extends Record<string, unknown> {
  physical_name: string;
  marker: string | null;
  rls: boolean;
  force_rls: boolean;
  kind: string;
  owner: string;
  columns: any[];
  policies: any[];
  grants: any[];
  constraints: any[];
  triggers: number;
  unsafe_indexes: number;
  rules: number;
}

// Includes actual expressions, role grants, column privileges and executable hooks.
// Never reads application rows or auth.users contents during schema discovery.
const CATALOG = `SELECT c.relname AS physical_name, pg_catalog.obj_description(c.oid, 'pg_class') AS marker,
 c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls, c.relkind AS kind, owner.rolname AS owner,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.attname, 'type', pg_catalog.format_type(a.atttypid,a.atttypmod), 'nullable', NOT a.attnotnull, 'default', pg_catalog.pg_get_expr(d.adbin,d.adrelid), 'generated', a.attgenerated, 'identity', a.attidentity,
 'grants', COALESCE((SELECT jsonb_agg(jsonb_build_object('role', CASE WHEN g.grantee=0 THEN 'PUBLIC' ELSE gr.rolname END, 'privilege',g.privilege_type,'grantable',g.is_grantable)) FROM pg_catalog.aclexplode(a.attacl) g LEFT JOIN pg_catalog.pg_roles gr ON gr.oid=g.grantee),'[]'::jsonb)) ORDER BY a.attnum)
 FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),'[]'::jsonb) AS columns,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name',p.polname,'command',p.polcmd,'permissive',p.polpermissive,'roles',(SELECT jsonb_agg(r.rolname ORDER BY r.rolname) FROM pg_catalog.pg_roles r WHERE r.oid=ANY(p.polroles)), 'using',pg_catalog.pg_get_expr(p.polqual,p.polrelid),'check',pg_catalog.pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY p.polname) FROM pg_catalog.pg_policy p WHERE p.polrelid=c.oid),'[]'::jsonb) AS policies,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('role',CASE WHEN g.grantee=0 THEN 'PUBLIC' ELSE gr.rolname END,'privilege',g.privilege_type,'grantable',g.is_grantable) ORDER BY gr.rolname,g.privilege_type) FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) g LEFT JOIN pg_catalog.pg_roles gr ON gr.oid=g.grantee),'[]'::jsonb) AS grants,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('type',co.contype,'definition',pg_catalog.pg_get_constraintdef(co.oid),'validated',co.convalidated) ORDER BY co.contype) FROM pg_catalog.pg_constraint co WHERE co.conrelid=c.oid),'[]'::jsonb) AS constraints,
 (SELECT count(*)::int FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS triggers,
 (SELECT count(*)::int FROM pg_catalog.pg_index i WHERE i.indrelid=c.oid AND (i.indexprs IS NOT NULL OR i.indpred IS NOT NULL OR (i.indisunique AND NOT i.indisprimary))) AS unsafe_indexes,
 (SELECT count(*)::int FROM pg_catalog.pg_rewrite r WHERE r.ev_class=c.oid) AS rules
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_roles owner ON owner.oid=c.relowner
 WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND left(c.relname, length($1))=$1 ORDER BY c.relname LIMIT 51`;

function expectedColumns(input: SupabaseDataTableInput): SupabaseDataColumn[] {
  return [
    {
      name: "id",
      type: "uuid",
      nullable: false,
      primaryKey: true,
      generated: true,
      hasDefault: true,
    },
    {
      name: "created_at",
      type: "timestamp",
      nullable: false,
      primaryKey: false,
      generated: true,
      hasDefault: true,
    },
    {
      name: "user_id",
      type: "uuid",
      nullable: input.accessMode === "public_read",
      primaryKey: false,
      generated: false,
      hasDefault: true,
    },
    ...input.columns.map((column) => ({
      ...column,
      primaryKey: false,
      generated: false,
      hasDefault: false,
    })),
  ];
}
const normalizeExpression = (value: unknown) =>
  typeof value === "string" ? value.replace(/[\s()]/g, "") : null;
function canonical(value: unknown): unknown {
  if (Array.isArray(value))
    return value
      .map(canonical)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
const sorted = (value: unknown) => JSON.stringify(canonical(value));
function grantsMatch(
  actual: any[],
  expected: Array<[string, string]>,
  owner: string,
) {
  return (
    sorted(
      actual
        .filter((grant) => grant.role !== owner)
        .map((grant) => [grant.role, grant.privilege, grant.grantable]),
    ) === sorted(expected.map(([role, privilege]) => [role, privilege, false]))
  );
}
function verified(catalog: Catalog, marker: Marker): boolean {
  const columns = expectedColumns(marker);
  if (
    !["postgres", "supabase_admin"].includes(catalog.owner) ||
    catalog.kind !== "r" ||
    !catalog.rls ||
    catalog.force_rls ||
    catalog.triggers !== 0 ||
    catalog.unsafe_indexes !== 0 ||
    catalog.rules !== 0 ||
    catalog.columns.length !== columns.length
  )
    return false;
  if (
    !columns.every((column, index) => {
      const actual = catalog.columns[index];
      const defaultValue =
        column.name === "id"
          ? "gen_random_uuid"
          : column.name === "created_at"
            ? "now"
            : column.name === "user_id"
              ? "auth.uid"
              : null;
      const privileges: Array<[string, string]> = reserved.has(column.name)
        ? column.name === "user_id"
          ? [["authenticated", "INSERT"]]
          : []
        : [
            ["authenticated", "INSERT"],
            ["authenticated", "UPDATE"],
          ];
      return (
        actual.name === column.name &&
        actual.type === types[column.type] &&
        actual.nullable === column.nullable &&
        actual.generated === "" &&
        actual.identity === "" &&
        normalizeExpression(actual.default) === defaultValue &&
        grantsMatch(actual.grants, privileges, catalog.owner)
      );
    })
  )
    return false;
  const policies = [
    {
      name: "bump_own_rows",
      command: "*",
      permissive: true,
      roles: ["authenticated"],
      using: "auth.uid=user_id",
      check: "auth.uid=user_id",
    },
  ];
  if (marker.accessMode === "public_read")
    policies.push({
      name: "bump_public_read",
      command: "r",
      permissive: true,
      roles: ["anon", "authenticated"],
      using: "true",
      check: null,
    } as any);
  if (
    sorted(
      catalog.policies.map((policy) => ({
        ...policy,
        using: normalizeExpression(policy.using),
        check: normalizeExpression(policy.check),
      })),
    ) !== sorted(policies)
  )
    return false;
  const grants: Array<[string, string]> = [
    ["authenticated", "SELECT"],
    ["authenticated", "DELETE"],
    ...[
      "SELECT",
      "INSERT",
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      "REFERENCES",
      "TRIGGER",
    ].map((privilege) => ["service_role", privilege] as [string, string]),
  ];
  // PostgreSQL 17 added MAINTAIN to ALL; it is harmless only for the broker's service role.
  if (
    catalog.grants.some(
      (grant) =>
        grant.role === "service_role" && grant.privilege === "MAINTAIN",
    )
  )
    grants.push(["service_role", "MAINTAIN"]);
  if (marker.accessMode === "public_read") grants.push(["anon", "SELECT"]);
  if (!grantsMatch(catalog.grants, grants, catalog.owner)) return false;
  return (
    sorted(catalog.constraints) ===
    sorted([
      { type: "p", definition: "PRIMARY KEY (id)", validated: true },
      {
        type: "f",
        definition:
          "FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE",
        validated: true,
      },
    ])
  );
}

export class SupabaseDatabase {
  private readonly prefix: string;
  private readonly projectId: string;
  private readonly query: Query;
  constructor(options: { projectId: string; query: Query }) {
    if (!/^[a-f0-9]{24}$/.test(options.projectId))
      throw invalid("A valid Bump project is required.");
    this.projectId = options.projectId;
    this.prefix = `bump_${options.projectId}_`;
    this.query = options.query;
  }

  private physical(logical: unknown) {
    return this.prefix + name(logical);
  }

  async signupCounts(days: unknown) {
    if (days !== 7 && days !== 30 && days !== 90) throw invalid("Choose a valid signup period.");
    const end = new Date();
    end.setUTCHours(0, 0, 0, 0);
    end.setUTCDate(end.getUTCDate() + 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - days);
    const rows = await this.query(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, count(*) AS count
       FROM auth.users WHERE created_at >= $1::timestamptz AND created_at < $2::timestamptz GROUP BY 1`,
      [start.toISOString(), end.toISOString()], true,
    );
    const counts = new Map(rows.map(row => [String(row.date), Number(row.count)]));
    return { buckets: Array.from({ length: days }, (_, index) => {
      const date = new Date(start);
      date.setUTCDate(date.getUTCDate() + index);
      const key = date.toISOString().slice(0, 10);
      return { date: key, count: counts.get(key) ?? 0 };
    }) };
  }
  private async catalog(): Promise<Catalog[]> {
    return (await this.query(CATALOG, [this.prefix], true)) as Catalog[];
  }
  private decode(
    catalog: Catalog,
  ): { marker: Marker; table: SupabaseDataTable } | null {
    try {
      if (typeof catalog.marker !== "string" || catalog.marker.length > 12_000)
        return null;
      const raw = JSON.parse(catalog.marker);
      if (
        !record(raw) ||
        !exactKeys(raw, [
          "version",
          "projectId",
          "name",
          "accessMode",
          "columns",
        ]) ||
        raw.version !== 1 ||
        raw.projectId !== this.projectId
      )
        return null;
      const input = parseDataTableInput({
        name: raw.name,
        accessMode: raw.accessMode,
        columns: raw.columns,
      });
      if (this.physical(input.name) !== catalog.physical_name) return null;
      const marker: Marker = {
        version: 1,
        projectId: this.projectId,
        ...input,
      };
      return {
        marker,
        table: {
          ...input,
          physicalName: catalog.physical_name,
          schema: "public",
          columns: expectedColumns(input),
          policyStatus: verified(catalog, marker) ? "verified" : "changed",
        },
      };
    } catch {
      return null;
    }
  }
  async schema(): Promise<SupabaseDataSchema> {
    return {
      tables: (await this.catalog())
        .map((item) => this.decode(item)?.table)
        .filter((item): item is SupabaseDataTable => Boolean(item)),
    };
  }
  async securityCatalog(): Promise<SupabaseSecurityCatalog> {
    const [catalog, roles] = await Promise.all([
      this.catalog(),
      this.query(`SELECT client.rolname AS name,
        (client.rolsuper OR client.rolbypassrls OR EXISTS (
          SELECT 1 FROM pg_catalog.pg_roles elevated
          WHERE (elevated.rolsuper OR elevated.rolbypassrls)
            AND pg_catalog.pg_has_role(client.oid, elevated.oid, 'MEMBER')
        )) AS privileged
        FROM pg_catalog.pg_roles client
        WHERE client.rolname IN ('anon', 'authenticated') ORDER BY client.rolname`, [], true),
    ]);
    const tables = catalog.flatMap(entry => {
      const table = this.decode(entry)?.table;
      return table ? [{ name: table.name, accessMode: table.accessMode, policyStatus: table.policyStatus }] : [];
    });
    return {
      fingerprint: createHash("sha256").update(JSON.stringify(canonical({ catalog, roles }))).digest("hex"),
      tables,
      unrecognized: catalog.length - tables.length,
      truncated: catalog.length > MAX_TABLES,
      unexpectedClientRoles: ["anon", "authenticated"].filter(name => !roles.some(role => role.name === name && role.privileged === false)),
    };
  }
  private async managed(logical: unknown) {
    const physical = this.physical(logical);
    const catalog = (await this.catalog()).find(
      (item) => item.physical_name === physical,
    );
    const decoded = catalog && this.decode(catalog);
    if (!catalog || !decoded)
      throw new SupabaseError(
        "This table is not managed by this Bump project.",
        "SUPABASE_DATA_TABLE_NOT_FOUND",
        404,
      );
    if (decoded.table.policyStatus !== "verified") throw changed();
    return { ...decoded, catalog };
  }

  /** Snapshot guard is reevaluated by each write with PostgreSQL's table DML lock held. */
  private guard(catalog: Catalog, parameter: number): string {
    // jsonb comparison ignores object key order. The server passes its observed,
    // validated catalog, not metadata supplied by a browser or model.
    return `(SELECT to_jsonb(snapshot) FROM (${CATALOG.replace(/ ORDER BY c.relname LIMIT 51$/, "").replace("left(c.relname, length($1))=$1", `c.relname=${literal(catalog.physical_name)}`)}) snapshot) = $${parameter}::jsonb`;
  }

  private tableDdl(input: SupabaseDataTableInput): string {
    const physical = this.physical(input.name);
    const table = `public.${identifier(physical)}`;
    const marker: Marker = { version: 1, projectId: this.projectId, ...input };
    const custom = input.columns.map(
      (column) =>
        `${identifier(column.name)} ${types[column.type]}${column.nullable ? "" : " NOT NULL"}`,
    );
    const insertColumns = [
      "user_id",
      ...input.columns.map((column) => column.name),
    ]
      .map(identifier)
      .join(",");
    const updateGrant = input.columns.length
      ? `GRANT UPDATE (${input.columns.map((column) => identifier(column.name)).join(",")}) ON ${table} TO authenticated;`
      : "";
    return `CREATE TABLE ${table} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(), user_id uuid${input.accessMode === "private" ? " NOT NULL" : ""} DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE${custom.length ? ", " + custom.join(", ") : ""});
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ${table} FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE ON ${table} TO authenticated;
GRANT INSERT (${insertColumns}) ON ${table} TO authenticated;
${updateGrant}
GRANT ALL ON ${table} TO service_role;
${input.accessMode === "public_read" ? `GRANT SELECT ON ${table} TO anon;` : ""}
CREATE POLICY bump_own_rows ON ${table} FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
${input.accessMode === "public_read" ? `CREATE POLICY bump_public_read ON ${table} FOR SELECT TO anon, authenticated USING (true);` : ""}
COMMENT ON TABLE ${table} IS ${literal(JSON.stringify(marker))};
NOTIFY pgrst, 'reload schema';`;
  }
  async createTable(input: unknown): Promise<SupabaseDataTable> {
    const selected = parseDataTableInput(input);
    const physical = this.physical(selected.name);
    const catalog = await this.catalog();
    const previous = catalog.find((item) => item.physical_name === physical);
    if (previous) {
      const decoded = this.decode(previous);
      if (!decoded || decoded.table.policyStatus !== "verified")
        throw changed();
      if (
        JSON.stringify({
          name: decoded.marker.name,
          accessMode: decoded.marker.accessMode,
          columns: decoded.marker.columns,
        }) !== JSON.stringify(selected)
      )
        throw invalid(
          "This table already exists with different columns or access. Add nullable columns to extend it.",
        );
      return decoded.table;
    }
    if (catalog.length >= MAX_TABLES)
      throw invalid(`A Bump app supports up to ${MAX_TABLES} managed tables.`);
    // A single DO statement makes DDL transactional. The advisory lock serializes
    // same-project creation retries without accepting a caller-defined SQL plan.
    await this
      .query(`DO $bump$ BEGIN PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${literal(this.prefix)},0));
IF pg_catalog.to_regclass(${literal(`public.${physical}`)}) IS NULL THEN
IF (SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND left(c.relname,${this.prefix.length})=${literal(this.prefix)}) >= ${MAX_TABLES} THEN RAISE EXCEPTION 'BUMP_TABLE_LIMIT'; END IF;
${this.tableDdl(selected)}
END IF; END $bump$;`);
    const current = await this.managed(selected.name);
    if (
      JSON.stringify(current.marker.columns) !==
        JSON.stringify(selected.columns) ||
      current.marker.accessMode !== selected.accessMode
    )
      throw invalid(
        "A different table definition was created concurrently. Refresh Data before continuing.",
      );
    return current.table;
  }
  async addColumns(
    tableName: unknown,
    input: unknown,
  ): Promise<SupabaseDataTable> {
    const additions = parseDataColumnInputs(input);
    if (!additions.length || additions.some((column) => !column.nullable))
      throw invalid(
        "Add one or more nullable columns so existing rows remain compatible.",
      );
    const current = await this.managed(tableName);
    const newColumns = additions.filter((column) => {
      const existing = current.marker.columns.find(
        (item) => item.name === column.name,
      );
      if (
        existing &&
        (existing.type !== column.type || existing.nullable !== column.nullable)
      )
        throw invalid("An existing column has a different definition.");
      return !existing;
    });
    if (!newColumns.length) return current.table;
    if (current.marker.columns.length + newColumns.length > MAX_COLUMNS)
      throw invalid(`Use at most ${MAX_COLUMNS} custom columns.`);
    const marker = {
      ...current.marker,
      columns: [...current.marker.columns, ...newColumns],
    };
    const table = `public.${identifier(current.table.physicalName)}`;
    // DDL is one locked transaction. The comparison detects any schema/policy
    // change since discovery before ALTER can touch a provider-managed table.
    const guard = this.guard(current.catalog, 1).replace(
      "$1::jsonb",
      `${literal(JSON.stringify(current.catalog))}::jsonb`,
    );
    await this
      .query(`DO $bump$ BEGIN LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE;
IF (${guard}) IS NOT TRUE THEN RAISE EXCEPTION 'BUMP_SCHEMA_CHANGED'; END IF;
ALTER TABLE ${table} ${newColumns.map((column) => `ADD COLUMN ${identifier(column.name)} ${types[column.type]}`).join(", ")};
GRANT INSERT (${newColumns.map((column) => identifier(column.name)).join(",")}), UPDATE (${newColumns.map((column) => identifier(column.name)).join(",")}) ON ${table} TO authenticated;
COMMENT ON TABLE ${table} IS ${literal(JSON.stringify(marker))};
NOTIFY pgrst, 'reload schema'; END $bump$;`);
    return (await this.managed(tableName)).table;
  }
  async rows(
    tableName: unknown,
    page: unknown = 1,
  ): Promise<SupabaseDataRowsResponse> {
    const selected =
      typeof page === "string" && /^\d{1,5}$/.test(page) ? Number(page) : page;
    if (
      !Number.isInteger(selected) ||
      Number(selected) < 1 ||
      Number(selected) > 10_000
    )
      throw invalid("Choose a valid data page.");
    const { table } = await this.managed(tableName);
    const rows = await this.query(
      `SELECT * FROM public.${identifier(table.physicalName)} ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [
        SUPABASE_DATA_PAGE_SIZE + 1,
        (Number(selected) - 1) * SUPABASE_DATA_PAGE_SIZE,
      ],
      true,
    );
    if (Buffer.byteLength(JSON.stringify(rows)) > 4 * 1024 * 1024)
      throw invalid(
        "This page contains too much data to display. Reduce large values before opening it in Bump.",
      );
    return {
      table,
      rows: rows.slice(0, SUPABASE_DATA_PAGE_SIZE),
      page: Number(selected),
      pageSize: SUPABASE_DATA_PAGE_SIZE,
      hasMore: rows.length > SUPABASE_DATA_PAGE_SIZE,
    };
  }
  private values(
    table: SupabaseDataTable,
    input: unknown,
    insert: boolean,
  ): Record<string, unknown> {
    if (
      !record(input) ||
      !Object.keys(input).length ||
      Buffer.byteLength(JSON.stringify(input)) > MAX_ROW_BYTES
    )
      throw invalid("Provide row values up to 64 KB.");
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      const column = table.columns.find((item) => item.name === key);
      if (!column || column.generated || (!insert && key === "user_id"))
        throw invalid(
          "Only editable columns may be changed. Row IDs, creation dates and existing ownership are protected.",
        );
      if (value === null) {
        if (!column.nullable)
          throw invalid(`The ${key} column requires a value.`);
        result[key] = null;
        continue;
      }
      let okay = false;
      if (column.type === "text")
        okay =
          typeof value === "string" &&
          !value.includes("\u0000") &&
          value.length <= 10_000 &&
          Buffer.byteLength(value) <= MAX_VALUE_BYTES;
      if (column.type === "number")
        okay =
          typeof value === "number" &&
          Number.isFinite(value) &&
          Math.abs(value) <= Number.MAX_SAFE_INTEGER;
      if (column.type === "boolean") okay = typeof value === "boolean";
      if (column.type === "uuid")
        okay = typeof value === "string" && uuidPattern.test(value);
      if (column.type === "timestamp")
        okay =
          typeof value === "string" &&
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(
            value,
          ) &&
          Number.isFinite(Date.parse(value));
      if (column.type === "json") {
        try {
          const encoded = JSON.stringify(value);
          okay =
            encoded !== undefined &&
            Buffer.byteLength(encoded) <= MAX_VALUE_BYTES &&
            !encoded.includes("\\u0000");
        } catch {
          /* Invalid JSON is rejected. */
        }
      }
      if (!okay)
        throw invalid(
          `Enter a valid ${column.type} value for ${key} (up to 16 KB).`,
        );
      result[key] = value;
    }
    if (insert)
      for (const column of table.columns) {
        if (
          !column.nullable &&
          !column.generated &&
          !Object.hasOwn(result, column.name)
        )
          throw invalid(`The ${column.name} column requires a value.`);
      }
    return result;
  }
  private rowId(input: unknown): string {
    if (typeof input !== "string" || !uuidPattern.test(input))
      throw invalid("Choose a valid row.");
    return input;
  }
  private parameters(
    table: SupabaseDataTable,
    values: Record<string, unknown>,
  ) {
    return Object.entries(values).map(([key, value]) =>
      table.columns.find((column) => column.name === key)!.type === "json" &&
      value !== null
        ? JSON.stringify(value)
        : value,
    );
  }
  async insertRow(
    tableName: unknown,
    input: unknown,
  ): Promise<SupabaseDataMutationResponse> {
    const current = await this.managed(tableName);
    const values = this.values(current.table, input, true);
    const keys = Object.keys(values);
    const params = this.parameters(current.table, values);
    params.push(JSON.stringify(current.catalog));
    const id = randomUUID();
    params.push(id);
    const rows = await this.query(
      `INSERT INTO public.${identifier(current.table.physicalName)} (id,${keys.map(identifier).join(",")}) SELECT $${params.length}::uuid,${keys.map((key, index) => `$${index + 1}::${types[current.table.columns.find((column) => column.name === key)!.type]}`).join(",")} WHERE ${this.guard(current.catalog, params.length - 1)} RETURNING *`,
      params,
    );
    if (!rows.length) throw changed();
    return { row: rows[0] };
  }

  /** Public example imports are insert-only; deterministic IDs preserve edited/existing records. */
  async importExamples(input: unknown): Promise<SupabaseExampleImportResult> {
    const selected = parseSupabaseExampleImport(input);
    const current = await this.managed(selected.table);
    if (current.table.accessMode !== 'public_read') {
      throw new SupabaseError('Example imports are allowed only in public-read tables. Private user tables must start empty.', 'SUPABASE_PRIVATE_EXAMPLES_FORBIDDEN', 403);
    }
    const values = selected.rows.map(row => ({ ...this.values(current.table, { ...row.values, user_id: null }, true), id: supabaseExampleRowId(this.projectId, selected.table, row.sampleId) }));
    const columns = current.table.columns.filter(column => !column.generated && column.name !== 'user_id');
    const names = ['id', ...columns.map(column => column.name)].map(identifier);
    const definitions = ['id uuid', ...columns.map(column => `${identifier(column.name)} ${types[column.type]}`)];
    // One bounded JSON parameter supports a full 50-row batch with every column.
    // User values never enter SQL text and ownership is always explicit null.
    const rows = await this.query(`INSERT INTO public.${identifier(current.table.physicalName)} (${names.join(',')},user_id)
SELECT examples.*,NULL::uuid FROM jsonb_to_recordset($2::jsonb) AS examples(${definitions.join(',')}) WHERE ${this.guard(current.catalog, 1)}
ON CONFLICT (id) DO NOTHING RETURNING id`, [JSON.stringify(current.catalog), JSON.stringify(values)]);
    // An empty result can mean every example already exists or catalog drift.
    if (!rows.length) await this.managed(selected.table);
    if (rows.length > selected.rows.length) throw changed();
    return { inserted: rows.length, skipped: selected.rows.length - rows.length };
  }
  async updateRow(
    tableName: unknown,
    rowId: unknown,
    input: unknown,
  ): Promise<SupabaseDataMutationResponse> {
    const id = this.rowId(rowId);
    const current = await this.managed(tableName);
    const values = this.values(current.table, input, false);
    const keys = Object.keys(values);
    const params = this.parameters(current.table, values);
    params.push(id, JSON.stringify(current.catalog));
    const rows = await this.query(
      `UPDATE public.${identifier(current.table.physicalName)} SET ${keys.map((key, index) => `${identifier(key)}=$${index + 1}::${types[current.table.columns.find((column) => column.name === key)!.type]}`).join(",")} WHERE id=$${params.length - 1}::uuid AND ${this.guard(current.catalog, params.length)} RETURNING *`,
      params,
    );
    if (!rows.length) {
      await this.managed(tableName);
      throw new SupabaseError(
        "This row no longer exists. Refresh the table.",
        "SUPABASE_DATA_ROW_NOT_FOUND",
        404,
      );
    }
    return { row: rows[0] };
  }
  async deleteRow(
    tableName: unknown,
    rowId: unknown,
  ): Promise<{ deleted: true }> {
    const id = this.rowId(rowId);
    const current = await this.managed(tableName);
    const rows = await this.query(
      `DELETE FROM public.${identifier(current.table.physicalName)} WHERE id=$1::uuid AND ${this.guard(current.catalog, 2)} RETURNING id`,
      [id, JSON.stringify(current.catalog)],
    );
    if (!rows.length) {
      await this.managed(tableName);
      throw new SupabaseError(
        "This row no longer exists. Refresh the table.",
        "SUPABASE_DATA_ROW_NOT_FOUND",
        404,
      );
    }
    return { deleted: true };
  }
}
