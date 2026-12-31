import { parse, toSql, astVisitor } from "pgsql-ast-parser";
import { AppDatabaseError, appIdentifier } from "./config.js";
const functions = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "coalesce",
  "nullif",
  "lower",
  "upper",
  "length",
  "trim",
  "concat",
  "concat_ws",
  "abs",
  "round",
  "ceil",
  "floor",
  "date_trunc",
  "date_part",
  "now",
  "jsonb_build_object",
  "json_build_object",
  "jsonb_agg",
  "json_agg",
  "array_agg",
]);
const types = new Set([
  "text",
  "varchar",
  "integer",
  "int",
  "bigint",
  "numeric",
  "decimal",
  "boolean",
  "bool",
  "uuid",
  "timestamp",
  "timestamptz",
  "date",
  "json",
  "jsonb",
  "float",
  "float8",
  "double precision",
]);
export function validateAppSql(
  sql: unknown,
  mode: "read" | "write",
): { sql: string; tables: string[] } {
  const invalid = (message: string): never => {
    throw new AppDatabaseError(message, "APP_DATABASE_INVALID_SQL");
  };
  if (typeof sql !== "string" || !sql.trim() || Buffer.byteLength(sql) > 16_384)
    return invalid("Provide SQL of at most 16 KB.");
  let statements;
  try {
    statements = parse(sql);
  } catch {
    return invalid(
      "This SQL syntax is not supported. Use a single SELECT, INSERT, UPDATE or DELETE statement.",
    );
  }
  if (statements.length !== 1)
    return invalid("Execute exactly one statement per call.");
  const statement: any = statements[0];
  if (
    !(
      mode === "read"
        ? ["select", "union", "union all"]
        : ["insert", "update", "delete"]
    ).includes(statement.type)
  )
    return invalid(
      "Use query_app_database for reads, mutate_app_database for records, and apply_app_database_migration for schema changes.",
    );
  if (
    mode === "write" &&
    ["update", "delete"].includes(statement.type) &&
    !statement.where
  )
    return invalid("UPDATE and DELETE require an explicit WHERE condition.");
  const tables = new Set<string>();
  const visitor = astVisitor((map) => ({
    tableRef: (t) => {
      if (t.schema && t.schema !== "app")
        return invalid(
          "SQL tools can access application tables only. Use manage_app_users for registered accounts.",
        );
      tables.add(appIdentifier(t.name));
      map.super().tableRef(t);
    },
    call: (call) => {
      if (
        call.function.schema ||
        !functions.has(call.function.name.toLowerCase())
      )
        return invalid("This function is not allowed in application SQL.");
      map.super().call(call);
    },
    dataType: (type) => {
      if ("schema" in type && type.schema)
        return invalid("Custom SQL casts are not supported.");
      if ("name" in type && !types.has(String(type.name).toLowerCase()))
        return invalid("This SQL cast is not supported.");
      map.super().dataType(type);
    },
  }));
  // Reject unsupported nested operations before traversal; never silently allow new AST node types.
  let nodes = 0;
  const inspect = (node: any, depth = 0) => {
    if (++nodes > 2048 || depth > 32)
      return invalid(
        "SQL expression is too complex. Split it into smaller queries.",
      );
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((value) => inspect(value, depth + 1));
      return;
    }
    if (
      node.type &&
      [
        "with",
        "with recursive",
        "set",
        "show",
        "set timezone",
        "prepare",
        "execute",
        "copy",
      ].includes(node.type)
    )
      return invalid(
        "CTEs, session changes and administrative statements are not supported.",
      );
    if (
      node !== statement &&
      ["insert", "update", "delete"].includes(node.type)
    )
      return invalid("Nested mutations are not supported.");
    if (
      node.type === "cast" &&
      (node.to?.schema || !types.has(String(node.to?.name || "").toLowerCase()))
    )
      return invalid("This SQL cast is not supported.");
    if (
      (node.type === "select" && node.into) ||
      node.for ||
      node.overriding ||
      node.onConflict
    )
      return invalid(
        "SELECT INTO, row locking, overrides and ON CONFLICT are not supported by this SQL tool.",
      );
    if (node.type === "select" && node.limit?.limit?.value > 200)
      return invalid("Read at most 200 rows per call.");
    Object.values(node).forEach((value) => inspect(value, depth + 1));
  };
  inspect(statement);
  try {
    visitor.statement(statement);
  } catch (error) {
    if (error instanceof AppDatabaseError) throw error;
    return invalid("This SQL construct is not supported.");
  }
  if (!tables.size && mode === "write")
    return invalid("Select an application table.");
  return { sql: toSql.statement(statement), tables: [...tables] };
}
export function sqlParameters(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    Buffer.byteLength(JSON.stringify(value)) > 65_536
  )
    throw new AppDatabaseError(
      "Provide at most 100 SQL parameters totaling 64 KB.",
    );
  return value;
}
