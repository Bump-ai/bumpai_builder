import type {
  AppDatabasePolicy,
  AppDatabaseRules,
  AppDatabaseTableInput,
  AppDatabaseScalar,
} from "../../../src/types/app-database.js";
import {
  AppDatabaseError,
  appIdentifier,
  quoteIdentifier as q,
} from "./config.js";

const fail = (message: string): never => {
  throw new AppDatabaseError(message, "APP_DATABASE_POLICY_INVALID");
};
const keys = (v: any, allowed: string[]) => {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !allowed.includes(k))
  )
    fail("Use only the documented structured policy fields.");
};
export const scalar = (v: unknown): v is AppDatabaseScalar =>
  v === null ||
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v)) ||
  (typeof v === "string" && v.length <= 512 && !v.includes("\0"));
/** SQL literals originate only from validated JSON, never raw expressions. Parameters cannot be used in CREATE POLICY. */
export const policyLiteral = (v: AppDatabaseScalar): string =>
  v === null
    ? "NULL"
    : typeof v === "string"
      ? `'${v.replace(/'/g, "''")}'`
      : String(v);
const values = (v: unknown, array = false) => {
  if (
    array
      ? !Array.isArray(v) || v.length < 1 || v.length > 20 || !v.every(scalar)
      : !scalar(v)
  )
    fail("Policy values must be bounded JSON scalars; IN uses 1–20 scalars.");
};
const logicalType = (type: string | undefined) =>
  (
    ({
      "double precision": "number",
      numeric: "decimal",
      "timestamp with time zone": "timestamp",
      jsonb: "json",
    }) as Record<string, string>
  )[type || ""] || type;
const typeOf = (t: AppDatabaseTableInput, name: string) =>
  name === "id"
    ? "uuid"
    : name === "user_id"
      ? "text"
      : name === "created_at"
        ? "timestamp"
        : logicalType(t.columns.find((c) => c.name === name)?.type);
function typedValue(type: string | undefined, value: unknown) {
  const valid = (v: unknown): boolean =>
    v === null || type === "text"
      ? v === null || typeof v === "string"
      : type === "boolean"
        ? typeof v === "boolean"
        : ["integer", "decimal", "number"].includes(type || "")
          ? typeof v === "number" &&
            Number.isFinite(v) &&
            (type !== "integer" || Number.isInteger(v))
          : type === "uuid"
            ? typeof v === "string" && /^[a-f\d-]{36}$/i.test(v)
            : type === "timestamp"
              ? typeof v === "string" &&
                /^\d{4}-\d{2}-\d{2}T/.test(v) &&
                Number.isFinite(Date.parse(v))
              : false;
  if (!(Array.isArray(value) ? value.every(valid) : valid(value)))
    fail(
      "Policy literal does not match its column type; JSON policies support NULL checks only.",
    );
}
export function parseRules(
  value: unknown,
  table: AppDatabaseTableInput,
): AppDatabaseRules {
  keys(value, ["select", "insert", "update", "delete"]);
  let nodes = 0;
  const columns = new Set([
    "id",
    "user_id",
    "created_at",
    ...table.columns.map((c) => c.name),
  ]);
  const visit = (p: any, depth = 0): AppDatabasePolicy => {
    if (++nodes > 64 || depth > 5)
      fail("Policies are limited to 64 nodes and five levels per table.");
    keys(p, ["op", "rules", "column", "value", "table", "matches"]);
    const exact = (allowed: string[]) => keys(p, ["op", ...allowed]);
    if (["owner", "member", "public", "deny"].includes(p.op)) {
      exact([]);
      return { op: p.op };
    }
    if (["all", "any"].includes(p.op)) {
      exact(["rules"]);
      if (!Array.isArray(p.rules) || !p.rules.length || p.rules.length > 8)
        fail("Use 1–8 rules per boolean group.");
      return { op: p.op, rules: p.rules.map((r: any) => visit(r, depth + 1)) };
    }
    if (p.op === "exists") {
      exact(["table", "matches"]);
      appIdentifier(p.table);
      if (
        !Array.isArray(p.matches) ||
        !p.matches.length ||
        p.matches.length > 8
      )
        fail("Lookups require 1–8 matching fields.");
      return {
        op: "exists",
        table: p.table,
        matches: p.matches.map((m: any) => {
          keys(m, ["column", "source", "field", "value"]);
          appIdentifier(m.column);
          if (m.source === "row") {
            keys(m, ["column", "source", "field"]);
            if (!columns.has(m.field)) fail("Lookup row field does not exist.");
            return { column: m.column, source: "row", field: m.field };
          }
          if (m.source === "uid") {
            keys(m, ["column", "source"]);
            return { column: m.column, source: "uid" };
          }
          keys(m, ["column", "value"]);
          values(m.value, Array.isArray(m.value));
          return { column: m.column, value: m.value };
        }),
      };
    }
    if (
      !["eq", "ne", "lt", "lte", "gt", "gte", "in"].includes(p.op) ||
      !columns.has(p.column)
    )
      fail("Unsupported policy operation or column.");
    exact(["column", "value"]);
    if (p.value && typeof p.value === "object" && !Array.isArray(p.value)) {
      keys(p.value, ["claim"]);
      if (p.value.claim !== "uid" || !["eq", "ne"].includes(p.op))
        fail(
          "Only the native UID claim and equality comparisons are supported.",
        );
      if (typeOf(table, p.column) !== "text")
        fail("Native UIDs require a text policy column.");
    } else {
      values(p.value, p.op === "in");
      typedValue(typeOf(table, p.column), p.value);
      if (p.value === null && !["eq", "ne"].includes(p.op))
        fail("NULL supports eq/ne only.");
    }
    return { op: p.op, column: p.column, value: p.value };
  };
  const result: AppDatabaseRules = {};
  for (const command of ["select", "insert", "delete"] as const)
    if ((value as any)[command] !== undefined)
      result[command] = visit((value as any)[command]);
  if ((value as any).update !== undefined) {
    const update = (value as any).update;
    keys(update, ["using", "check"]);
    result.update = { using: visit(update.using), check: visit(update.check) };
  }
  return result;
}
export function ruleDependencies(rules?: AppDatabaseRules): string[] {
  const targets = new Set<string>();
  const visit = (p?: AppDatabasePolicy) => {
    if (!p) return;
    if (p.op === "exists") targets.add(p.table);
    else if ("rules" in p) p.rules.forEach(visit);
  };
  [
    rules?.select,
    rules?.insert,
    rules?.update?.using,
    rules?.update?.check,
    rules?.delete,
  ].forEach(visit);
  return [...targets];
}
export function compileRule(
  p: AppDatabasePolicy | undefined,
  table: AppDatabaseTableInput,
  tables: AppDatabaseTableInput[] = [],
): string {
  if (!p || p.op === "deny") return "false";
  const member = `auth.uid() IS NOT NULL AND current_setting('bump.user_kind',true)${table.allowGuests ? "=ANY(ARRAY['member'::text,'guest'::text])" : "='member'"}`;
  if (p.op === "public") return "true";
  if (p.op === "member") return `(${member})`;
  if (p.op === "owner") return `(auth.uid()=user_id AND ${member})`;
  const literal = (v: AppDatabaseScalar, type?: string) =>
    `${policyLiteral(v)}${v !== null && type === "uuid" ? "::uuid" : v !== null && type === "timestamp" ? "::timestamptz" : ""}`;
  if ("rules" in p)
    return `(${p.rules.map((r) => compileRule(r, table, tables)).join(p.op === "all" ? " AND " : " OR ")})`;
  if (p.op === "exists")
    return `(${p.matches.some((m) => "source" in m && m.source === "uid") ? `${member} AND ` : ""}EXISTS(SELECT 1 FROM app.${q(p.table)} bump_lookup WHERE ${p.matches
      .map((m) => {
        const left = `bump_lookup.${q(m.column)}`;
        if ("source" in m)
          return `${left}=${m.source === "uid" ? "auth.uid()" : `${q(table.name)}.${q(m.field)}`}`;
        const target = tables.find((t) => t.name === p.table),
          type = target ? typeOf(target, m.column) : undefined;
        if (Array.isArray(m.value))
          return `${left}=ANY(ARRAY[${m.value.map((v) => literal(v, type)).join(",")}])`;
        return m.value === null
          ? `${left} IS NULL`
          : `${left}=${literal(m.value, type)}`;
      })
      .join(" AND ")}))`;
  if (!("column" in p)) return fail("Invalid policy.");
  const left = q(p.column);
  if (p.op === "in")
    return `${left}=ANY(ARRAY[${(p.value as AppDatabaseScalar[]).map((v) => literal(v, typeOf(table, p.column))).join(",")}])`;
  if (p.value === null) return `${left} IS ${p.op === "ne" ? "NOT " : ""}NULL`;
  const right =
    typeof p.value === "object"
      ? "auth.uid()"
      : literal(p.value, typeOf(table, p.column));
  return `(${typeof p.value === "object" ? `${member} AND ` : ""}${left}${({ eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" } as Record<string, string>)[p.op]}${right})`;
}
export function validatePolicyGraph(tables: AppDatabaseTableInput[]) {
  const done = new Map<string, { cost: number; height: number }>(),
    visiting = new Set<string>();
  const col = typeOf;
  const visit = (
    table: AppDatabaseTableInput,
    command: "select" | "insert" | "update" | "delete",
  ): { cost: number; height: number } => {
    const key = `${table.name}:${command}`;
    if (done.has(key)) return done.get(key)!;
    if (visiting.has(key))
      fail(
        "Recursive RLS dependencies are not supported. Make membership/share reads independent of the records they authorize.",
      );
    visiting.add(key);
    let cost = 1,
      height = 0;
    const include = (dependency: { cost: number; height: number }) => {
      cost += dependency.cost;
      height = Math.max(height, dependency.height + 1);
      if (cost > 256 || height > 8)
        fail(
          "Expanded RLS dependencies exceed the 256-node/eight-level planning budget. Simplify the authorization model.",
        );
    };
    if (command !== "select") include(visit(table, "select"));
    const walk = (p?: AppDatabasePolicy): void => {
      if (!p) return;
      if (++cost > 256) fail("Expanded RLS planning budget exceeded.");
      if ("rules" in p) return p.rules.forEach(walk);
      if (p.op !== "exists") return;
      const target = tables.find((t) => t.name === p.table);
      if (
        !target ||
        target.viewOf ||
        !(target.permissions ?? ["select"]).includes("select")
      )
        fail("Policy lookups require readable managed base tables.");
      for (const match of p.matches) {
        const type = col(target!, match.column);
        if (
          !type ||
          ("source" in match &&
            (match.source === "uid"
              ? type !== "text"
              : type !== col(table, match.field)))
        )
          fail("Policy lookup columns/types do not match.");
        if ("value" in match) typedValue(type, match.value);
      }
      // A default owner-writable table must never serve as a self-issued permission grant.
      const ownedIdentity =
        target!.access === "private" &&
        p.matches.some(
          (m) => "source" in m && m.source === "row" && m.column === "id",
        ) &&
        p.matches.some(
          (m) => "source" in m && m.source === "uid" && m.column === "user_id",
        );
      if (
        !target!.rules &&
        !ownedIdentity &&
        (target!.permissions ?? ["select", "insert", "update", "delete"]).some(
          (c) => c === "insert" || c === "update",
        )
      )
        fail(
          "Authorization lookup tables need explicit grant-management rules or read-only visitor permissions; default self-owned writes allow privilege escalation. An exact private owner-record id plus native user_id lookup is also supported.",
        );
      include(visit(target!, "select"));
    };
    (command === "update"
      ? [table.rules?.update?.using, table.rules?.update?.check]
      : [table.rules?.[command]]
    ).forEach(walk);
    // Shared parent guards and invoker views also execute target SELECT policies.
    for (const targetName of [
      ...(table.viewOf ? [table.viewOf] : []),
      ...table.columns
        .filter((c) => c.references?.scope === "shared")
        .map((c) => c.references!.table),
    ]) {
      const target = tables.find((t) => t.name === targetName);
      if (target) include(visit(target, "select"));
    }
    visiting.delete(key);
    const result = { cost, height };
    done.set(key, result);
    return result;
  };
  tables.forEach((table) =>
    (["select", "insert", "update", "delete"] as const).forEach((command) =>
      visit(table, command),
    ),
  );
}
/** CORS may admit a signed-out read attempt; PostgreSQL still decides which rows match. */
export function mayReadAnonymously(
  table: Pick<
    AppDatabaseTableInput,
    "name" | "access" | "rules" | "permissions" | "viewOf"
  >,
  tables: Array<
    Pick<
      AppDatabaseTableInput,
      "name" | "access" | "rules" | "permissions" | "viewOf"
    >
  >,
  seen = new Set<string>(),
): boolean {
  if (
    seen.has(table.name) ||
    !(table.permissions ?? ["select"]).includes("select")
  )
    return false;
  const next = new Set([...seen, table.name]);
  if (table.viewOf) {
    const parent = tables.find((t) => t.name === table.viewOf);
    return Boolean(parent && mayReadAnonymously(parent, tables, next));
  }
  if (!table.rules) return table.access === "public_read";
  const test = (rule?: AppDatabasePolicy): boolean => {
    if (!rule || ["owner", "member", "deny"].includes(rule.op)) return false;
    if (rule.op === "public") return true;
    if ("rules" in rule)
      return rule.op === "all" ? rule.rules.every(test) : rule.rules.some(test);
    if (rule.op === "exists") {
      if (rule.matches.some((m) => "source" in m && m.source === "uid"))
        return false;
      const target = tables.find((t) => t.name === rule.table);
      return Boolean(target && mayReadAnonymously(target, tables, next));
    }
    return (
      "value" in rule &&
      (rule.value === null ||
        typeof rule.value !== "object" ||
        Array.isArray(rule.value))
    );
  };
  return test(table.rules.select);
}
