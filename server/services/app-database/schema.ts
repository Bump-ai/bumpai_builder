import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  AppDatabaseColumnInput,
  AppDatabaseSchema,
  AppDatabaseTableInput,
} from "../../../src/types/app-database.js";
import {
  AppDatabaseError,
  appIdentifier,
  projectNames,
  quoteIdentifier as q,
} from "./config.js";
import { withProjectTransaction } from "./postgres.js";
import { definitionExtras, defaultCommands } from "./definitionExtras.js";
import { dependencyOrder, referenceName } from "./relationships.js";
import { parseRules, ruleDependencies } from "./policies.js";
import {
  columnExtras,
  columnOptions,
  defaultSql,
  constraintSql,
  accountReferenceName,
  accountReferenceIndex,
  accountDeletion,
} from "./column-rules.js";
import { MAX_MANAGED_TABLES } from "./limits.js";
import {
  installManagedTimestamps,
  managedTimestampsVerified,
} from "./managed-timestamps.js";
import {
  policyExpressions,
  normalizePolicy,
  referenceScope,
  validateAccessRelationships,
  verifyAccessPlan,
  validateAccessExpectations,
  inheritAccessDefaults,
  canonical,
} from "./access.js";
const sqlTypes: Record<string, string> = {
  text: "text",
  number: "double precision",
  integer: "integer",
  decimal: "numeric",
  boolean: "boolean",
  uuid: "uuid",
  timestamp: "timestamp with time zone",
  json: "jsonb",
};
const reserved = new Set(["id", "user_id", "created_at"]);
const compact = (value: string | null) => (value || "").replace(/[\s()]/g, "");
export function parseTableDefinitions(input: unknown): AppDatabaseTableInput[] {
  if (Buffer.byteLength(JSON.stringify(input) || "") > 131072)
    throw new AppDatabaseError(
      "A managed migration is limited to 128 KiB; use smaller compatible batches.",
    );
  if (!Array.isArray(input) || !input.length || input.length > 8)
    throw new AppDatabaseError("Provide one to eight table definitions.");
  const names = new Set<string>();
  return input.map((value) => {
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).some(
        (key) =>
          ![
            "name",
            "access",
            "columns",
            "permissions",
            "indexes",
            "viewOf",
            "allowGuests",
            "rules",
            "writable",
          ].includes(key),
      )
    )
      throw new AppDatabaseError(
        "Provide table name, access, columns and optional permissions/indexes or viewOf.",
      );
    const name = appIdentifier(value.name);
    if (names.has(name))
      throw new AppDatabaseError("Table names must be unique.");
    names.add(name);
    if (
      !["private", "member_read", "public_read"].includes(value.access) ||
      !Array.isArray(value.columns) ||
      value.columns.length > 32
    )
      throw new AppDatabaseError(
        "Choose private/member_read/public_read access and at most 32 custom columns.",
      );
    const seen = new Set<string>();
    const columns: AppDatabaseColumnInput[] = value.columns.map(
      (column: any) => {
        if (
          !column ||
          typeof column !== "object" ||
          Object.keys(column).some(
            (key) =>
              ![
                "name",
                "type",
                "nullable",
                "references",
                ...columnOptions,
              ].includes(key),
          )
        )
          throw new AppDatabaseError(
            "Provide column name, type, nullable and optional references.",
          );
        const columnName = appIdentifier(column.name);
        if (
          reserved.has(columnName) ||
          seen.has(columnName) ||
          !Object.hasOwn(sqlTypes, column.type) ||
          typeof column.nullable !== "boolean"
        )
          throw new AppDatabaseError(
            "Invalid or duplicate column. id, user_id and created_at are supplied by Bump.",
          );
        let references: AppDatabaseColumnInput["references"];
        if (column.references !== undefined) {
          const ref = column.references;
          if (
            !ref ||
            typeof ref !== "object" ||
            Object.keys(ref).some(
              (key) => !["table", "column", "onDelete", "scope"].includes(key),
            ) ||
            column.type !== "uuid" ||
            ref.column !== "id" ||
            (ref.onDelete !== undefined &&
              !["restrict", "cascade"].includes(ref.onDelete)) ||
            (ref.scope !== undefined &&
              !["same_owner", "shared", "reference"].includes(ref.scope))
          )
            throw new AppDatabaseError(
              "Relationships use a UUID field, base-table id and restrict/cascade deletion.",
            );
          references = {
            table: appIdentifier(ref.table),
            column: "id",
            onDelete: ref.onDelete || "restrict",
            ...(ref.scope ? { scope: ref.scope } : {}),
          };
        }
        seen.add(columnName);
        return {
          name: columnName,
          type: column.type,
          nullable: column.nullable,
          ...columnExtras(column, column.type, column.nullable),
          ...(references ? { references } : {}),
        };
      },
    );
    const extras = definitionExtras(value, [
      "id",
      "created_at",
      "user_id",
      ...columns.map((column) => column.name),
    ]);
    if (value.viewOf !== undefined) {
      if (value.rules !== undefined || value.writable !== undefined)
        throw new AppDatabaseError(
          "Views inherit base-table policies and cannot define rules or writable columns.",
        );
      if (value.allowGuests !== undefined)
        throw new AppDatabaseError(
          "Views inherit guest access from their source table; set allowGuests on the base table.",
        );
      appIdentifier(value.viewOf);
      if (
        value.viewOf === name ||
        extras.indexes?.length ||
        extras.permissions?.some((command) => command !== "select")
      )
        throw new AppDatabaseError(
          "Views project one base table, have no indexes, and support select only.",
        );
      return {
        name,
        access: value.access,
        columns,
        viewOf: value.viewOf,
        permissions: ["select"],
      };
    }
    const table: AppDatabaseTableInput = {
      name,
      access: value.access,
      columns,
      ...extras,
    };
    if (value.rules !== undefined) table.rules = parseRules(value.rules, table);
    if (value.writable !== undefined) {
      const w = value.writable;
      if (
        !w ||
        typeof w !== "object" ||
        Array.isArray(w) ||
        Object.keys(w).some((k) => !["insert", "update"].includes(k)) ||
        ["insert", "update"].some(
          (k) =>
            !Array.isArray(w[k]) ||
            new Set(w[k]).size !== w[k].length ||
            w[k].some(
              (c: unknown) =>
                !columns.some((col) => col.name === c && !col.onUpdate),
            ),
        )
      )
        throw new AppDatabaseError(
          "writable requires insert/update lists of distinct custom column names, excluding server-managed timestamps.",
        );
      table.writable = { insert: [...w.insert], update: [...w.update] };
    }
    return table;
  });
}
async function columnContract(client: PoolClient, table: string) {
  const defaults = (
    await client.query(
      `SELECT a.attname AS name,pg_get_expr(d.adbin,d.adrelid) AS expression FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped AND a.attname NOT IN ('id','created_at','user_id') ORDER BY a.attname`,
      [`app.${table}`],
    )
  ).rows;
  const checks = (
    await client.query(
      `SELECT conname AS name,pg_get_constraintdef(oid) AS expression FROM pg_constraint WHERE conrelid=$1::regclass AND contype='c' ORDER BY conname`,
      [`app.${table}`],
    )
  ).rows;
  return { defaults, checks };
}
async function catalog(
  client: PoolClient,
  projectId: string,
  focus?: string[],
): Promise<AppDatabaseSchema> {
  const revision = (
    await client.query("SELECT revision FROM bump_internal.state")
  ).rows[0].revision;
  const definitions = (
    await client.query(
      "SELECT name, definition,to_jsonb(t)->'contract' AS contract FROM bump_internal.tables t ORDER BY name",
    )
  ).rows;
  const names = projectNames(projectId);
  let selected: Set<string> | undefined;
  if (focus) {
    if (!focus.length || focus.length > 32)
      throw new AppDatabaseError("Focus on 1–32 runtime tables.");
    selected = new Set<string>();
    const add = (name: string) => {
      appIdentifier(name);
      if (selected!.has(name)) return;
      selected!.add(name);
      const definition = definitions.find((item) => item.name === name)
        ?.definition as AppDatabaseTableInput | undefined;
      if (!definition) return;
      for (const dependency of [
        ...ruleDependencies(definition.rules),
        ...(definition.viewOf ? [definition.viewOf] : []),
        ...definition.columns.flatMap((c) =>
          c.references ? [c.references.table] : [],
        ),
      ])
        add(dependency);
    };
    focus.forEach(add);
  }
  const runtime = (
    await client.query(
      "SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname=$1",
      [names.runtime],
    )
  ).rows[0];
  const memberships = Number(
    (
      await client.query(
        "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=$1",
        [names.runtime],
      )
    ).rows[0].count,
  );
  const hooks = Number(
    (
      await client.query(
        "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app'",
      )
    ).rows[0].count,
  );
  const helpers = (
    await client.query(
      "SELECT p.proname,p.prosrc,p.prosecdef,p.provolatile,p.proconfig,r.rolname AS owner FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='auth' AND p.proname IN ('uid','backend_ready')",
    )
  ).rows;
  const roleSafe =
    runtime &&
    !runtime.rolsuper &&
    !runtime.rolbypassrls &&
    !runtime.rolcreaterole &&
    !runtime.rolcreatedb &&
    memberships === 0 &&
    hooks === 0 &&
    helpers.length === 2 &&
    helpers.every(
      (helper) =>
        helper.owner === names.owner &&
        helper.provolatile === "s" &&
        (helper.proname === "uid"
          ? !helper.prosecdef &&
            helper.prosrc.trim() ===
              "SELECT NULLIF(current_setting('bump.user_id', true), '')"
          : helper.prosecdef &&
            helper.prosrc.trim() ===
              "SELECT NOT paused FROM bump_internal.state WHERE singleton" &&
            helper.proconfig?.includes("search_path=pg_catalog")),
    );
  const tables: AppDatabaseSchema["tables"] = [];
  for (const item of definitions) {
    if (selected && !selected.has(item.name)) continue;
    const definition: AppDatabaseTableInput = item.definition;
    const relation = (
      await client.query(
        `SELECT c.oid,c.relkind,c.relrowsecurity,c.relforcerowsecurity,c.reloptions,r.rolname AS owner,c.reltuples,
      (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal)::int AS triggers
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='app' AND c.relname=$1`,
        [item.name],
      )
    ).rows[0];
    const columns = relation
      ? (
          await client.query(
            `SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,NOT a.attnotnull AS nullable,pg_get_expr(d.adbin,d.adrelid) AS default
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
            [relation.oid],
          )
        ).rows
      : [];
    const policies = relation
      ? (
          await client.query(
            `SELECT p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,ARRAY(SELECT rolname::text FROM pg_roles WHERE oid=ANY(p.polroles)) AS roles,pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check FROM pg_policy p WHERE p.polrelid=$1 ORDER BY polname`,
            [relation.oid],
          )
        ).rows
      : [];
    const grants = relation
      ? (
          await client.query(
            `SELECT CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE r.rolname END AS role,x.privilege_type AS privilege,x.is_grantable AS grantable
      FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) x LEFT JOIN pg_roles r ON r.oid=x.grantee WHERE c.oid=$1`,
            [relation.oid],
          )
        ).rows
      : [];
    const columnGrants = relation
      ? (
          await client.query(
            `SELECT a.attname AS column,CASE WHEN g.grantee=0 THEN 'PUBLIC' ELSE r.rolname END AS role,g.privilege_type AS privilege,g.is_grantable AS grantable
      FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) g LEFT JOIN pg_roles r ON r.oid=g.grantee WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped`,
            [relation.oid],
          )
        ).rows
      : [];
    if (definition.viewOf) {
      const projection = [
        "id",
        "created_at",
        "user_id",
        ...definition.columns.map((column) => column.name),
      ];
      const actualSql =
        relation?.relkind === "v"
          ? (
              await client.query(
                "SELECT pg_get_viewdef($1::oid,false) AS sql",
                [relation.oid],
              )
            ).rows[0].sql
          : "";
      // The transaction search_path is pinned to app,pg_catalog; PostgreSQL omits visible qualifiers.
      const expectedSql = `SELECT ${projection.map(q).join(",")} FROM ${q(definition.viewOf)};`;
      const normalize = (sql: string) => sql.replace(/[\s\"]/g, "");
      const source = definitions.find((item) => item.name === definition.viewOf)
        ?.definition as AppDatabaseTableInput | undefined;
      const verified = Boolean(
        roleSafe &&
          relation?.relkind === "v" &&
          relation.owner === names.owner &&
          relation.triggers === 0 &&
          relation.reloptions?.includes("security_invoker=true") &&
          relation.reloptions?.includes("security_barrier=true") &&
          normalize(actualSql) === normalize(expectedSql) &&
          columns.length === projection.length &&
          columns.every((column, i) => column.name === projection[i]) &&
          policies.length === 0 &&
          columnGrants.length === 0 &&
          grants.every(
            (grant) =>
              grant.role === names.owner ||
              ([names.manager, names.runtime].includes(grant.role) &&
                grant.privilege === "SELECT" &&
                !grant.grantable),
          ) &&
          [names.manager, names.runtime].every((role) =>
            grants.some(
              (grant) => grant.role === role && grant.privilege === "SELECT",
            ),
          ) &&
          source &&
          !source.viewOf &&
          source.access === definition.access &&
          definition.columns.every((column) =>
            source.columns.some(
              (next) =>
                next.name === column.name &&
                next.type === column.type &&
                next.nullable === column.nullable,
            ),
          ),
      );
      tables.push({
        name: item.name,
        viewOf: definition.viewOf,
        allowGuests: Boolean(source?.allowGuests),
        access: definition.access,
        permissions: ["select"] as any,
        indexes: [],
        columns: columns.map((column) => ({
          name: column.name,
          type: column.type,
          nullable: true,
          generated: ["id", "created_at"].includes(column.name),
        })),
        policies: [],
        verified,
        approximateRows: 0,
      });
      continue;
    }
    const columnsSafe =
      columnGrants.every(
        (grant) =>
          grant.role === names.owner ||
          (grant.role === names.runtime &&
            !reserved.has(grant.column) &&
            !definition.columns.find((c) => c.name === grant.column)
              ?.onUpdate &&
            !grant.grantable &&
            ["INSERT", "UPDATE"].includes(grant.privilege) &&
            (
              definition.writable?.[
                grant.privilege.toLowerCase() as "insert" | "update"
              ] ?? definition.columns.map((c) => c.name)
            ).includes(grant.column)),
      ) &&
      definition.columns
        .filter((c) => !c.onUpdate)
        .every((column) =>
          ["INSERT", "UPDATE"].every(
            (privilege) =>
              !(
                definition.writable?.[
                  privilege.toLowerCase() as "insert" | "update"
                ] ?? definition.columns.map((c) => c.name)
              ).includes(column.name) ||
              columnGrants.some(
                (grant) =>
                  grant.role === names.runtime &&
                  grant.column === column.name &&
                  grant.privilege === privilege,
              ),
          ),
        );
    // Compare actual expressions against catalog-normalized expressions generated by our own known policies.
    const expressions = policyExpressions(
      definition,
      definitions.map((item) => item.definition),
    );
    const expectedOwn = expressions.owns;
    const permissionCommands = definition.permissions ?? defaultCommands;
    const commandByPolicy: Record<string, string> = {
      bump_read: "select",
      bump_insert: "insert",
      bump_update: "update",
      bump_delete: "delete",
    };
    const expected = [
      {
        name: "bump_manage",
        command: "*",
        role: names.manager,
        using: "true",
        check: "true",
      },
      {
        name: "bump_read",
        command: "r",
        role: names.runtime,
        using: expressions.read,
        check: "",
      },
      {
        name: "bump_insert",
        command: "a",
        role: names.runtime,
        using: "",
        check: expressions.insert,
      },
      {
        name: "bump_update",
        command: "w",
        role: names.runtime,
        using: expressions.updateUsing,
        check: expressions.updateCheck,
      },
      {
        name: "bump_delete",
        command: "d",
        role: names.runtime,
        using: expressions.delete,
        check: "",
      },
    ].filter(
      (policy) =>
        policy.name === "bump_manage" ||
        permissionCommands.includes(commandByPolicy[policy.name] as any),
    );
    const expectedColumns = [
      { name: "id", type: "uuid", nullable: false },
      { name: "created_at", type: "timestamp with time zone", nullable: false },
      {
        name: "user_id",
        type: "text",
        nullable: definition.access === "public_read",
      },
      ...definition.columns.map((column) => ({
        name: column.name,
        type: sqlTypes[column.type],
        nullable: column.nullable,
      })),
    ];
    const actualIndexes = relation
      ? (
          await client.query(
            `SELECT ic.relname AS name,i.indisunique AS unique,i.indisvalid AS valid,ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num,position) JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num ORDER BY k.position) AS columns,i.indexprs IS NOT NULL OR i.indpred IS NOT NULL AS expression FROM pg_index i JOIN pg_class ic ON ic.oid=i.indexrelid WHERE i.indrelid=$1`,
            [relation.oid],
          )
        ).rows
      : [];
    const indexesSafe =
      (definition.indexes || []).every((index) =>
        actualIndexes.some(
          (actual) =>
            actual.name === `${item.name}_${index.name}` &&
            actual.unique === Boolean(index.unique) &&
            actual.valid &&
            !actual.expression &&
            JSON.stringify(actual.columns) === JSON.stringify(index.columns),
        ),
      ) &&
      definition.columns
        .filter((c) => c.accountReference)
        .every((c) =>
          actualIndexes.some(
            (index) =>
              index.name === accountReferenceIndex(item.name, c.name) &&
              index.valid &&
              !index.unique &&
              !index.expression &&
              canonical(index.columns) === canonical([c.name]),
          ),
        );
    const foreignKeys = relation
      ? (
          await client.query(
            `SELECT con.conname AS name,con.convalidated AS validated,con.condeferrable AS deferrable,con.condeferred AS deferred,con.confdeltype AS deletion,con.confupdtype AS update,n.nspname AS schema,c.relname AS target,ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(num,pos) JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.num ORDER BY k.pos) AS columns,ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(num,pos) JOIN pg_attribute a ON a.attrelid=con.confrelid AND a.attnum=k.num ORDER BY k.pos) AS targets FROM pg_constraint con JOIN pg_class c ON c.oid=con.confrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE con.conrelid=$1 AND con.contype='f'`,
            [relation.oid],
          )
        ).rows
      : [];
    const references = definition.columns.filter((column) => column.references);
    const accountReferences = definition.columns.filter(
      (column) => column.accountReference,
    );
    const referencesSafe =
      foreignKeys.length === references.length + accountReferences.length &&
      accountReferences.every((column) =>
        foreignKeys.some(
          (key) =>
            key.name === accountReferenceName(item.name, column.name) &&
            key.validated &&
            key.deferrable &&
            key.deferred &&
            key.deletion ===
              (accountDeletion(column) === "restrict" ? "r" : "n") &&
            key.update === "a" &&
            key.schema === "auth" &&
            key.target === "users" &&
            canonical(key.columns) === canonical([column.name]) &&
            canonical(key.targets) === canonical(["id"]),
        ),
      ) &&
      references.every((column) =>
        foreignKeys.some(
          (key) =>
            key.name === referenceName(item.name, column.name) &&
            key.validated &&
            !key.deferrable &&
            key.deletion ===
              (column.references!.onDelete === "cascade" ? "c" : "r") &&
            key.update === "a" &&
            key.schema === "app" &&
            key.target === column.references!.table &&
            JSON.stringify(key.columns) ===
              JSON.stringify(
                referenceScope(column.references!) !== "same_owner"
                  ? [column.name]
                  : [column.name, "user_id"],
              ) &&
            JSON.stringify(key.targets) ===
              JSON.stringify(
                referenceScope(column.references!) !== "same_owner"
                  ? ["id"]
                  : ["id", "user_id"],
              ),
        ),
      );
    const verified = Boolean(
      relation &&
        relation.relkind === "r" &&
        relation.relrowsecurity &&
        relation.relforcerowsecurity &&
        relation.owner === names.owner &&
        (definition.columns.some((c) => c.onUpdate)
          ? await managedTimestampsVerified(client, definition, names.owner)
          : relation.triggers === 0) &&
        columns.length === expectedColumns.length &&
        expectedColumns.every((column, i) =>
          ["name", "type", "nullable"].every(
            (key) => columns[i][key] === (column as any)[key],
          ),
        ) &&
        compact(columns[0]?.default) === "gen_random_uuid" &&
        compact(columns[1]?.default) === "now" &&
        compact(columns[2]?.default) === "auth.uid" &&
        policies.length === expected.length &&
        expected.every((policy) =>
          policies.some(
            (actual) =>
              actual.name === policy.name &&
              actual.command === policy.command &&
              actual.roles.length === 1 &&
              actual.roles[0] === policy.role &&
              normalizePolicy(actual.using) === normalizePolicy(policy.using) &&
              normalizePolicy(actual.check) === normalizePolicy(policy.check),
          ),
        ) &&
        grants.every(
          (grant) =>
            [names.owner, names.manager, names.runtime].includes(grant.role) &&
            (grant.role === names.owner || !grant.grantable) &&
            (grant.role !== names.runtime ||
              ["SELECT", "DELETE"].includes(grant.privilege)),
        ),
    );
    const accessSafe =
      roleSafe &&
      columnsSafe &&
      indexesSafe &&
      referencesSafe &&
      policies.every((policy) => policy.permissive) &&
      (item.contract
        ? canonical(await columnContract(client, item.name)) ===
          canonical(item.contract)
        : columns.slice(3).every((column) => column.default === null) &&
          !definition.columns.some((c) =>
            columnOptions.some((k) => c[k] !== undefined),
          ));
    tables.push({
      name: item.name,
      access: definition.access,
      permissions: permissionCommands,
      indexes: definition.indexes || [],
      allowGuests: Boolean(definition.allowGuests),
      ...(definition.rules ? { rules: definition.rules } : {}),
      ...(definition.writable ? { writable: definition.writable } : {}),
      columns: columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        generated:
          ["id", "created_at"].includes(column.name) ||
          Boolean(
            definition.columns.find((c) => c.name === column.name)?.onUpdate,
          ),
        ...Object.fromEntries(
          columnOptions
            .filter(
              (k) =>
                definition.columns.find((c) => c.name === column.name)?.[k] !==
                undefined,
            )
            .map((k) => [
              k,
              definition.columns.find((c) => c.name === column.name)![k],
            ]),
        ),
        ...(definition.columns.find((field) => field.name === column.name)
          ?.references
          ? {
              references: definition.columns.find(
                (field) => field.name === column.name,
              )!.references,
            }
          : {}),
      })),
      policies: policies.map((policy) => ({
        ...policy,
        roles: policy.roles.map((role: string) =>
          role === names.runtime
            ? "app_user"
            : role === names.manager
              ? "project_admin"
              : role,
        ),
      })),
      verified: Boolean(verified && accessSafe),
      approximateRows: Math.max(0, Math.round(relation?.reltuples || 0)),
    });
  }
  for (const table of tables)
    if (
      table.viewOf &&
      !tables.find((source) => source.name === table.viewOf)?.verified
    )
      table.verified = false;
  const latest = (
    await client.query(
      "SELECT revision,to_jsonb(m)->'access_plan' AS plan FROM bump_internal.migrations m WHERE to_jsonb(m)->'access_plan'->>'hash' IS NOT NULL ORDER BY revision DESC LIMIT 1",
    )
  ).rows[0];
  const reviewedTables = latest?.plan
    ? (
        await client.query(`SELECT DISTINCT ON (x.table_name) to_jsonb(m)->'access_plan' AS plan,x.table_name
    FROM bump_internal.migrations m CROSS JOIN LATERAL
    (SELECT DISTINCT e->>'table' AS table_name FROM jsonb_array_elements(COALESCE(to_jsonb(m)->'access_plan'->'expectations','[]'::jsonb)) e) x
    ORDER BY x.table_name,m.revision DESC`)
      ).rows.filter((row) => tables.some((t) => t.name === row.table_name))
    : [];
  return {
    revision,
    tables,
    ...(latest?.plan
      ? {
          accessReview: {
            revision: latest.revision,
            purpose: latest.plan.purpose,
            expectations: reviewedTables.flatMap((row) =>
              row.plan.expectations.filter(
                (e: any) =>
                  e.table === row.table_name &&
                  tables.some((t) => t.name === e.table),
              ),
            ),
            ...(reviewedTables.some((row) => row.plan.context)
              ? {
                  context: {
                    audiences: reviewedTables.flatMap((row) =>
                      (row.plan.context?.audiences || []).filter(
                        (a: any) => a.table === row.table_name,
                      ),
                    ),
                    stateChecks: reviewedTables.flatMap((row) =>
                      (row.plan.context?.stateChecks || []).filter(
                        (s: any) => s.table === row.table_name,
                      ),
                    ),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}
export const getDatabaseSchema = (
  projectId: string,
  focus?: string[],
): Promise<AppDatabaseSchema> =>
  withProjectTransaction(
    projectId,
    "owner",
    (client) => catalog(client, projectId, focus),
    undefined,
    true,
  );
export async function assertDatabaseVerified(
  projectId: string,
  focus?: string[],
): Promise<AppDatabaseSchema> {
  const schema = await getDatabaseSchema(projectId, focus);
  if (schema.tables.some((table) => !table.verified))
    throw new AppDatabaseError(
      "Application schema or access policies changed. Review Data → Policies before continuing.",
      "APP_DATABASE_POLICY_CHANGED",
      409,
    );
  if (schema.accessReview?.expectations.length)
    validateAccessExpectations(
      schema.tables,
      schema.accessReview.expectations,
      false,
    );
  return schema;
}
export async function applyDatabaseMigration(
  projectId: string,
  input: unknown,
  expectedRevision: number,
  authorization?: { planId: string; actor: string; backendEpoch?: number },
): Promise<AppDatabaseSchema> {
  const definitions = parseTableDefinitions(input),
    names = projectNames(projectId);
  if (authorization)
    inheritAccessDefaults(
      definitions,
      (await getDatabaseSchema(projectId)).tables,
    );
  const accessPlan = authorization
    ? verifyAccessPlan(
        authorization.planId,
        projectId,
        authorization.actor,
        definitions,
        expectedRevision,
        authorization.backendEpoch,
      )
    : undefined;
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0)
    throw new AppDatabaseError(
      "Provide the schema revision returned by get_app_database_schema.",
    );
  const request = {
    definitions,
    expectedRevision,
    ...(accessPlan ? { accessPlan } : {}),
  };
  const hash = createHash("sha256")
    .update(accessPlan ? canonical(request) : JSON.stringify(request))
    .digest("hex");
  return withProjectTransaction(
    projectId,
    "owner",
    async (transaction) => {
      const migrationSql: string[] = [];
      const client = new Proxy(transaction, {
        get(target, property, receiver) {
          if (property !== "query") return Reflect.get(target, property, receiver);
          return async (sql: string, parameters?: unknown[]) => {
            const result = await target.query(sql, parameters);
            if (!parameters?.length && /^(CREATE|ALTER|DROP|GRANT|REVOKE)\s/i.test(sql.trim()) &&
                !/^ALTER TABLE bump_internal\.(tables|migrations)\s/i.test(sql.trim())) {
              migrationSql.push(sql.trim());
            }
            return result;
          };
        },
      });
      const state = (
        await client.query(
          "SELECT revision,paused FROM bump_internal.state FOR UPDATE",
        )
      ).rows[0];
      if (state.paused)
        throw new AppDatabaseError(
          "Resume the project backend before changing its schema.",
        );
      if (authorization?.backendEpoch !== undefined) {
        const { requireProjectBackend } = await import("./service.js");
        if (
          (await requireProjectBackend(projectId)).authEpoch !==
          authorization.backendEpoch
        )
          throw new AppDatabaseError(
            "The backend changed after access planning. Inspect and plan again.",
            "APP_DATABASE_ACCESS_PLAN_CHANGED",
            409,
          );
      }
      if (
        (
          await client.query(
            "SELECT 1 FROM bump_internal.migrations WHERE request_hash=$1",
            [hash],
          )
        ).rowCount
      )
        return catalog(client, projectId);
      if (state.revision !== expectedRevision)
        throw new AppDatabaseError(
          "The schema changed. Inspect it again before applying this migration.",
          "APP_DATABASE_REVISION_CHANGED",
          409,
        );
      const before = await catalog(client, projectId);
      if (before.tables.some((table) => !table.verified))
        throw new AppDatabaseError(
          "Resolve policy drift before applying another migration.",
        );
      const existingDefinitions = (
        await client.query("SELECT definition FROM bump_internal.tables")
      ).rows.map((r) => r.definition) as AppDatabaseTableInput[];
      inheritAccessDefaults(definitions, before.tables);
      if (!accessPlan)
        for (const next of definitions) {
          const prior = existingDefinitions.find((t) => t.name === next.name);
          const shared =
            Boolean(next.rules || next.writable) ||
            next.access === "member_read" ||
            next.columns.some(
              (c) => c.references && referenceScope(c.references) === "shared",
            );
          if (
            shared &&
            !next.viewOf &&
            (!prior ||
              prior.access !== next.access ||
              canonical(prior.rules) !== canonical(next.rules) ||
              canonical(prior.writable) !== canonical(next.writable) ||
              Boolean(prior.allowGuests) !== Boolean(next.allowGuests) ||
              JSON.stringify(prior.permissions ?? defaultCommands) !==
                JSON.stringify(next.permissions ?? defaultCommands) ||
              next.columns.some(
                (c) =>
                  c.references &&
                  referenceScope(c.references) === "shared" &&
                  referenceScope(
                    prior.columns.find((old) => old.name === c.name)
                      ?.references || { table: "", column: "id" },
                  ) !== "shared",
              ))
          )
            throw new AppDatabaseError(
              "Plan new or changed shared access with plan_app_database_access before applying it.",
              "APP_DATABASE_ACCESS_PLAN_REQUIRED",
              409,
            );
        }
      const proposed = existingDefinitions
        .filter((t) => !definitions.some((next) => next.name === t.name))
        .concat(definitions);
      dependencyOrder(proposed);
      validateAccessRelationships(proposed);
      for (const prior of existingDefinitions) {
        const next = definitions.find((t) => t.name === prior.name);
        if (
          next &&
          (next.access !== prior.access ||
            canonical(next.rules) !== canonical(prior.rules) ||
            canonical(next.writable) !== canonical(prior.writable))
        ) {
          if (!accessPlan)
            throw new AppDatabaseError(
              "Changing an existing audience requires a revision-bound access plan.",
              "APP_DATABASE_ACCESS_PLAN_REQUIRED",
              409,
            );
          for (const dependent of existingDefinitions.filter(
            (t) =>
              t.viewOf === prior.name ||
              t.columns.some(
                (c) =>
                  c.references?.table === prior.name &&
                  referenceScope(c.references) === "shared",
              ),
          )) {
            if (!definitions.some((t) => t.name === dependent.name))
              throw new AppDatabaseError(
                `Include dependent ${dependent.name} when reviewing the audience of ${prior.name}.`,
              );
          }
        }
      }
      if (
        new Set([
          ...before.tables.map((table) => table.name),
          ...definitions.map((table) => table.name),
        ]).size > MAX_MANAGED_TABLES
      )
        throw new AppDatabaseError(
          `This project supports up to ${MAX_MANAGED_TABLES} managed application tables.`,
        );
      // Create all new base relations before compiling policies. Write policies may
      // read another table whose SELECT policy is independent of this command.
      for (const definition of definitions.filter(
        (t) => !t.viewOf && !before.tables.some((old) => old.name === t.name),
      )) {
        await client.query(
          `CREATE TABLE app.${q(definition.name)} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz NOT NULL DEFAULT now(),user_id text ${definition.access !== "public_read" ? "NOT NULL" : ""} DEFAULT auth.uid()${definition.columns.map((column) => `,${q(column.name)} ${sqlTypes[column.type]}${defaultSql(column)}${column.nullable ? "" : " NOT NULL"}`).join("")})`,
        );
      }
      for (const definition of dependencyOrder(proposed).filter((table) =>
        definitions.includes(table),
      )) {
        const prior = (
          await client.query(
            "SELECT definition FROM bump_internal.tables WHERE name=$1",
            [definition.name],
          )
        ).rows[0]?.definition as AppDatabaseTableInput | undefined;
        if (
          prior &&
          definition.permissions === undefined &&
          prior.permissions !== undefined
        )
          definition.permissions = [...prior.permissions];
        if (
          prior &&
          definition.allowGuests === undefined &&
          prior.allowGuests !== undefined
        )
          definition.allowGuests = prior.allowGuests;
        if (
          prior &&
          definition.indexes === undefined &&
          prior.indexes !== undefined
        )
          definition.indexes = prior.indexes.map((index) => ({
            ...index,
            columns: [...index.columns],
          }));
        for (const column of definition.columns) {
          const old = prior?.columns.find(
            (item) => item.name === column.name,
          )?.references;
          if (old) {
            if (
              column.references &&
              ["table", "column", "onDelete"].some(
                (key) => (old as any)[key] !== (column.references as any)[key],
              )
            )
              throw new AppDatabaseError(
                "Existing relationships must be preserved.",
              );
            if (
              column.references &&
              referenceScope(column.references) !== referenceScope(old)
            ) {
              if (!accessPlan)
                throw new AppDatabaseError(
                  "Changing relationship scope requires a reviewed access plan.",
                );
              await client.query(
                `ALTER TABLE app.${q(definition.name)} DROP CONSTRAINT ${q(referenceName(definition.name, column.name))}`,
              );
            } else column.references = { ...old };
          }
        }
        if (
          prior?.indexes?.some(
            (index) =>
              !definition.indexes?.some(
                (next) =>
                  next.name === index.name &&
                  Boolean(next.unique) === Boolean(index.unique) &&
                  JSON.stringify(next.columns) ===
                    JSON.stringify(index.columns),
              ),
          )
        )
          throw new AppDatabaseError(
            "Existing indexes must be preserved. Use additive index definitions.",
          );
        const table = `app.${q(definition.name)}`;
        if (definition.viewOf) {
          const source = (
            await client.query(
              "SELECT definition FROM bump_internal.tables WHERE name=$1",
              [definition.viewOf],
            )
          ).rows[0]?.definition as AppDatabaseTableInput | undefined;
          if (
            !source ||
            source.viewOf ||
            source.access !== definition.access ||
            definition.columns.some(
              (column) =>
                !source.columns.some(
                  (next) =>
                    next.name === column.name &&
                    next.type === column.type &&
                    next.nullable === column.nullable &&
                    columnOptions.every(
                      (k) => canonical(next[k]) === canonical(column[k]),
                    ),
                ),
            )
          )
            throw new AppDatabaseError(
              "A view must project existing columns of one verified base table with matching access.",
            );
          if (
            prior &&
            JSON.stringify({ ...prior, permissions: ["select"] }) !==
              JSON.stringify({ ...definition, permissions: ["select"] })
          ) {
            // JSONB reorders object keys; compare the supported contract semantically.
            if (
              prior.viewOf !== definition.viewOf ||
              prior.access !== definition.access ||
              prior.columns.length !== definition.columns.length ||
              prior.columns.some((column, i) =>
                Object.entries(column).some(
                  ([key, value]) =>
                    (definition.columns[i] as any)[key] !== value,
                ),
              )
            )
              throw new AppDatabaseError(
                "Existing view definitions are immutable. Create a separately named compatible view.",
              );
          }
          if (!prior) {
            const projection = [
              "id",
              "created_at",
              "user_id",
              ...definition.columns.map((column) => column.name),
            ];
            await client.query(
              `CREATE VIEW ${table} WITH (security_invoker=true,security_barrier=true) AS SELECT ${projection.map(q).join(",")} FROM app.${q(definition.viewOf)}`,
            );
            await client.query(
              `GRANT SELECT ON ${table} TO ${q(names.manager)},${q(names.runtime)}`,
            );
          }
          await client.query(
            "INSERT INTO bump_internal.tables(name,definition) VALUES($1,$2) ON CONFLICT(name) DO NOTHING",
            [definition.name, definition],
          );
          continue;
        }
        if (prior?.viewOf)
          throw new AppDatabaseError("A view cannot be converted to a table.");
        if (prior) {
          if (
            prior.columns.some((c) => {
              const next = definition.columns.find((n) => n.name === c.name);
              return (
                next &&
                columnOptions.some(
                  (k) => canonical(next[k]) !== canonical(c[k]),
                )
              );
            })
          )
            throw new AppDatabaseError(
              "Existing defaults and constraints are immutable; add a compatible field and backfill deliberately.",
            );
          if (
            (prior.access !== definition.access && !accessPlan) ||
            prior.columns.some(
              (column) =>
                !definition.columns.some(
                  (next) =>
                    next.name === column.name &&
                    next.type === column.type &&
                    next.nullable === column.nullable &&
                    columnOptions.every(
                      (k) => canonical(next[k]) === canonical(column[k]),
                    ),
                ),
            )
          )
            throw new AppDatabaseError(
              "This migration would change existing columns or access rules. Use additive compatible changes.",
            );
          if (prior.access !== definition.access)
            await client.query(
              `ALTER TABLE ${table} ALTER COLUMN user_id ${definition.access === "public_read" ? "DROP" : "SET"} NOT NULL`,
            );
          for (const column of definition.columns.filter(
            (column) => !prior.columns.some((old) => old.name === column.name),
          )) {
            if (!column.nullable && column.default == null)
              throw new AppDatabaseError(
                "Added required columns need a non-null default to preserve existing records.",
              );
            await client.query(
              `ALTER TABLE ${table} ADD COLUMN ${q(column.name)} ${sqlTypes[column.type]}${defaultSql(column)}${column.nullable ? "" : " NOT NULL"}`,
            );
          }
        } else {
          await client.query(
            `CREATE INDEX ${q(`${definition.name}_owner`)} ON ${table}(user_id); ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
          );
          await client.query(
            `CREATE POLICY bump_manage ON ${table} TO ${q(names.manager)} USING (true) WITH CHECK (true)`,
          );
        }
        for (const column of definition.columns) {
          const check = constraintSql(definition.name, column);
          if (check && !prior?.columns.some((c) => c.name === column.name))
            await client.query(
              `ALTER TABLE ${table} ADD CONSTRAINT ${q(check.name)} CHECK (${check.expression})`,
            );
          if (
            column.accountReference &&
            !prior?.columns.some((c) => c.name === column.name)
          ) {
            await client.query(
              `ALTER TABLE ${table} ADD CONSTRAINT ${q(accountReferenceName(definition.name, column.name))} FOREIGN KEY (${q(column.name)}) REFERENCES auth.users(id) ON DELETE ${accountDeletion(column) === "restrict" ? "RESTRICT" : "SET NULL"} DEFERRABLE INITIALLY DEFERRED`,
            );
            await client.query(
              `CREATE INDEX ${q(accountReferenceIndex(definition.name, column.name))} ON ${table}(${q(column.name)})`,
            );
          }
        }
        const expressions = policyExpressions(definition, proposed),
          owns = expressions.owns;
        const definitionsByCommand = {
          select: {
            name: "bump_read",
            sql: `FOR SELECT USING (${expressions.read})`,
          },
          insert: {
            name: "bump_insert",
            sql: `FOR INSERT WITH CHECK (${expressions.insert})`,
          },
          update: {
            name: "bump_update",
            sql: `FOR UPDATE USING (${expressions.updateUsing}) WITH CHECK (${expressions.updateCheck})`,
          },
          delete: {
            name: "bump_delete",
            sql: `FOR DELETE USING (${expressions.delete})`,
          },
        };
        for (const command of defaultCommands) {
          const policy = definitionsByCommand[command];
          await client.query(
            `DROP POLICY IF EXISTS ${q(policy.name)} ON ${table}`,
          );
          if ((definition.permissions ?? defaultCommands).includes(command)) {
            const sql = policy.sql.replace(
              /^FOR (SELECT|INSERT|UPDATE|DELETE)/,
              `FOR $1 TO ${q(names.runtime)}`,
            );
            await client.query(
              `CREATE POLICY ${q(policy.name)} ON ${table} ${sql}`,
            );
          }
        }
        await installManagedTimestamps(client, definition);
        for (const index of definition.indexes || [])
          await client.query(
            `CREATE ${index.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${q(`${definition.name}_${index.name}`)} ON ${table}(${index.columns.map(q).join(",")})`,
          );
        await client.query(
          `GRANT SELECT,INSERT,UPDATE,DELETE ON ${table} TO ${q(names.manager)}; GRANT SELECT,DELETE ON ${table} TO ${q(names.runtime)}`,
        );
        if (prior?.columns.length)
          await client.query(
            `REVOKE INSERT (${prior.columns.map((c) => q(c.name)).join(",")}), UPDATE (${prior.columns.map((c) => q(c.name)).join(",")}) ON ${table} FROM ${q(names.runtime)}`,
          );
        for (const command of ["insert", "update"] as const) {
          const allowed = (
            definition.writable?.[command] ??
            definition.columns.map((c) => c.name)
          ).filter(
            (name) =>
              !definition.columns.find((c) => c.name === name)?.onUpdate,
          );
          if (allowed.length)
            await client.query(
              `GRANT ${command.toUpperCase()} (${allowed.map(q).join(",")}) ON ${table} TO ${q(names.runtime)}`,
            );
        }
        await client.query(
          "ALTER TABLE bump_internal.tables ADD COLUMN IF NOT EXISTS contract jsonb",
        );
        await client.query(
          "INSERT INTO bump_internal.tables(name,definition,contract) VALUES($1,$2,$3) ON CONFLICT(name) DO UPDATE SET definition=excluded.definition,contract=excluded.contract",
          [
            definition.name,
            definition,
            await columnContract(client, definition.name),
          ],
        );
      }
      const all = (
        await client.query("SELECT definition FROM bump_internal.tables")
      ).rows.map((row) => row.definition) as AppDatabaseTableInput[];
      dependencyOrder(all);
      for (const definition of definitions.filter((table) => !table.viewOf))
        for (const column of definition.columns.filter(
          (column) => column.references,
        )) {
          const ref = column.references!,
            name = referenceName(definition.name, column.name);
          if (
            referenceScope(ref) === "same_owner" &&
            definition.access !== "private"
          )
            throw new AppDatabaseError(
              "Managed same-owner relationships require a private source table.",
            );
          const target = all.find((table) => table.name === ref.table);
          if (!target || target.viewOf)
            throw new AppDatabaseError(
              "Relationship target must be a base table.",
            );
          if (
            !(
              await client.query(
                "SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2",
                [`app.${definition.name}`, name],
              )
            ).rowCount
          ) {
            if (referenceScope(ref) === "same_owner")
              await client.query(
                `CREATE UNIQUE INDEX IF NOT EXISTS ${q(`bump_identity_${createHash("sha256").update(ref.table).digest("hex").slice(0, 20)}`)} ON app.${q(ref.table)}(id,user_id)`,
              );
            await client.query(
              `ALTER TABLE app.${q(definition.name)} ADD CONSTRAINT ${q(name)} FOREIGN KEY(${q(column.name)}${referenceScope(ref) === "same_owner" ? ",user_id" : ""}) REFERENCES app.${q(ref.table)}(id${referenceScope(ref) === "same_owner" ? ",user_id" : ""}) ON DELETE ${ref.onDelete === "cascade" ? "CASCADE" : "RESTRICT"}`,
            );
          }
        }
      await client.query("UPDATE bump_internal.state SET revision=revision+1");
      await client.query(
        "ALTER TABLE bump_internal.migrations ADD COLUMN IF NOT EXISTS access_plan jsonb, ADD COLUMN IF NOT EXISTS migration_sql jsonb",
      );
      const recordedPlan = accessPlan
        ? {
            ...accessPlan,
            expectations: [
              ...(before.accessReview?.expectations || []).filter(
                (e) => !definitions.some((t) => t.name === e.table),
              ),
              ...accessPlan.expectations,
            ],
          }
        : null;
      await client.query(
        "INSERT INTO bump_internal.migrations(id,request_hash,revision,definition,access_plan,migration_sql) VALUES($1,$2,$3,$4,$5,$6)",
        [
          randomUUID(),
          hash,
          state.revision + 1,
          JSON.stringify(definitions),
          recordedPlan ? JSON.stringify(recordedPlan) : null,
          JSON.stringify(migrationSql),
        ],
      );
      const after = await catalog(client, projectId);
      if (after.tables.some((table) => !table.verified))
        throw new AppDatabaseError(
          "Migration failed its security verification and was rolled back.",
        );
      if (after.accessReview)
        validateAccessExpectations(
          after.tables,
          after.accessReview.expectations,
          false,
        );
      return after;
    },
    undefined,
    false,
    "READ COMMITTED",
    "exclusive",
  );
}
