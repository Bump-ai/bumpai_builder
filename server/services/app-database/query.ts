import type {
  AppDatabaseSchema,
  AppDatabaseTable,
} from "../../../src/types/app-database.js";
import {
  AppDatabaseError,
  appIdentifier,
  quoteIdentifier as q,
} from "./config.js";
export type Predicate =
  | { op: "and" | "or"; conditions: Predicate[] }
  | {
      column: string;
      op:
        | "eq"
        | "ne"
        | "lt"
        | "lte"
        | "gt"
        | "gte"
        | "in"
        | "is_null"
        | "contains";
      value?: unknown;
    };
export interface RuntimeQuery {
  table: string;
  action: "select" | "insert" | "update" | "delete";
  values?: Record<string, unknown>;
  filters?: Record<string, unknown>;
  where?: Predicate;
  columns?: string[];
  order?: { column: string; descending?: boolean }[];
  after?: Record<string, unknown>;
  limit?: number;
  offset?: number;
  orderBy?: string;
  descending?: boolean;
  aggregate?: {
    metrics: Array<{
      name: string;
      op: "count" | "sum" | "avg" | "min" | "max";
      column?: string;
    }>;
    groupBy?: string[];
  };
  include?: Array<{
    name: string;
    table: string;
    foreignKey: string;
    relation?: "children" | "parent";
    columns?: string[];
    limit?: number;
  }>;
  expectedAffectedRows?: number;
}
export function compileQuery(
  input: RuntimeQuery,
  schema: AppDatabaseSchema,
  service = false,
) {
  const fail = (message: string): never => {
    throw new AppDatabaseError(message);
  };
  const object = (value: unknown, allowed: string[]) => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).some((k) => !allowed.includes(k))
    )
      fail("Provide a documented structured query.");
  };
  object(input, [
    "table",
    "action",
    "values",
    "filters",
    "where",
    "columns",
    "order",
    "after",
    "limit",
    "offset",
    "orderBy",
    "descending",
    "aggregate",
    "include",
    "expectedAffectedRows",
  ]);
  if (Buffer.byteLength(JSON.stringify(input)) > 65536)
    fail("Query input exceeds 64 KB.");
  const tableName = appIdentifier(input.table),
    table = schema.tables.find((t) => t.name === tableName);
  if (!table)
    throw new AppDatabaseError(
      "Application table not found.",
      "APP_DATABASE_TABLE_NOT_FOUND",
      404,
    );
  if (!["select", "insert", "update", "delete"].includes(input.action))
    fail("Unsupported data action.");
  if (table.viewOf && input.action !== "select") fail("Views are read-only.");
  const params: unknown[] = [],
    bind = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
  const column = (name: unknown, source = table): string => {
    appIdentifier(name);
    if (!source!.columns.some((c) => c.name === name))
      fail("Query column does not exist.");
    return q(name as string);
  };
  const projection = (names: unknown, source: AppDatabaseTable = table) => {
    if (names === undefined) return "*";
    if (
      !Array.isArray(names) ||
      !names.length ||
      names.length > 64 ||
      new Set(names).size !== names.length
    )
      fail("Choose 1–64 distinct projection columns.");
    return (names as unknown[]).map((name) => column(name, source)).join(",");
  };
  const entries = (value: unknown, writable: boolean) => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length > 64
    )
      fail("Provide bounded record fields.");
    return Object.entries(value as Record<string, unknown>).map(
      ([key, item]) => {
        column(key);
        if (
          writable &&
          (table.columns.find((c) => c.name === key)?.onUpdate ||
            [
              "id",
              "created_at",
              ...(service && input.action === "insert" ? [] : ["user_id"]),
            ].includes(key) ||
            (!service &&
              table.writable &&
              !table.writable[input.action as "insert" | "update"].includes(
                key,
              )))
        )
          fail(`The field ${key} is not writable.`);
        if (
          key === "user_id" &&
          writable &&
          (typeof item !== "string" || !/^[a-f0-9]{24}$/.test(item))
        )
          fail("Use an exact native account ID.");
        return [
          key,
          item !== null &&
          table.columns.find((c) => c.name === key)?.type === "jsonb"
            ? JSON.stringify(item)
            : item,
        ] as const;
      },
    );
  };
  let nodes = 0;
  const predicate = (p: Predicate, depth = 0): string => {
    if (++nodes > 32 || depth > 4)
      fail("Query predicates exceed 32 nodes/four levels.");
    if (!p || typeof p !== "object") fail("Invalid query predicate.");
    if ("conditions" in p) {
      object(p, ["op", "conditions"]);
      if (
        !["and", "or"].includes(p.op) ||
        !Array.isArray(p.conditions) ||
        !p.conditions.length ||
        p.conditions.length > 8
      )
        fail("Boolean predicates require 1–8 conditions.");
      return `(${p.conditions.map((c) => predicate(c, depth + 1)).join(p.op === "and" ? " AND " : " OR ")})`;
    }
    object(p, ["column", "op", "value"]);
    if (!("column" in p)) return fail("Predicate needs a column.");
    const name = column(p.column);
    if (p.op === "is_null") {
      if (p.value !== undefined && typeof p.value !== "boolean")
        fail("is_null takes a boolean.");
      return `${name} IS ${p.value === false ? "NOT " : ""}NULL`;
    }
    if (p.op === "in") {
      if (!Array.isArray(p.value) || !p.value.length || p.value.length > 50)
        fail("IN requires 1–50 values.");
      return `${name} IN (${(p.value as unknown[]).map(bind).join(",")})`;
    }
    if (p.op === "contains") {
      if (
        typeof p.value !== "string" ||
        p.value.length > 256 ||
        !/text/.test(table.columns.find((c) => c.name === p.column)!.type)
      )
        fail("contains requires a text field and at most 256 characters.");
      return `${name} ILIKE ${bind(`%${(p.value as string).replace(/[\\%_]/g, "\\$&")}%`)} ESCAPE '\\'`;
    }
    const op = (
      { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" } as Record<
        string,
        string
      >
    )[p.op];
    if (!op || p.value === undefined)
      fail("Choose a supported comparison with a value.");
    if (p.value === null) {
      if (!["eq", "ne"].includes(p.op)) fail("Use eq/ne for NULL.");
      return `${name} IS ${p.op === "ne" ? "NOT " : ""}NULL`;
    }
    return `${name}${op}${bind(p.value)}`;
  };
  const filters =
    input.filters === undefined ? [] : entries(input.filters, false);
  const conditions = filters.map(([key, value]) =>
    value === null ? `${q(key)} IS NULL` : `${q(key)}=${bind(value)}`,
  );
  if (input.where !== undefined) conditions.push(predicate(input.where));
  const exactId = filters.find(([key]) => key === "id")?.[1];
  if (
    ["update", "delete"].includes(input.action) &&
    (typeof exactId !== "string" || !/^[a-f\d-]{36}$/i.test(exactId))
  )
    fail("Changing a record requires its exact id filter.");
  if (
    input.expectedAffectedRows !== undefined &&
    (input.action === "select" ||
      !Number.isInteger(input.expectedAffectedRows) ||
      input.expectedAffectedRows < 0 ||
      input.expectedAffectedRows > 1)
  )
    fail("expectedAffectedRows must be 0 or 1 for a mutation.");
  if (
    input.action !== "select" &&
    [
      input.columns,
      input.order,
      input.after,
      input.aggregate,
      input.include,
      input.limit,
      input.offset,
      input.orderBy,
      input.descending,
    ].some((v) => v !== undefined)
  )
    fail("Read options cannot be used for mutations.");
  const relation = `app.${q(tableName)}`;
  let sql: string;
  if (input.action === "select") {
    const limit = input.limit ?? 50,
      offset = input.offset ?? 0;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 10000
    )
      fail("Choose a limit of 1–100 and offset of 0–10000.");
    if (input.descending !== undefined && typeof input.descending !== "boolean")
      fail("descending must be a boolean.");
    let selection = projection(input.columns),
      orderSql = "",
      groupSql = "";
    if (input.aggregate) {
      object(input.aggregate, ["metrics", "groupBy"]);
      if (
        input.columns ||
        input.include ||
        input.after ||
        input.orderBy ||
        input.descending !== undefined
      )
        fail(
          "Aggregates accept metrics/groupBy, filters, ordering, limit and offset.",
        );
      const { metrics, groupBy = [] } = input.aggregate;
      if (
        !Array.isArray(metrics) ||
        !metrics.length ||
        metrics.length > 8 ||
        !Array.isArray(groupBy) ||
        groupBy.length > 3 ||
        new Set(groupBy).size !== groupBy.length
      )
        fail("Use 1–8 metrics and up to three grouping columns.");
      const names = new Set(groupBy),
        groups = groupBy.map((c) => column(c));
      selection = [
        ...groups,
        ...metrics.map((m) => {
          object(m, ["name", "op", "column"]);
          appIdentifier(m.name);
          if (
            names.has(m.name) ||
            !["count", "sum", "avg", "min", "max"].includes(m.op)
          )
            fail(
              "Choose distinct metric names and supported aggregate operations.",
            );
          names.add(m.name);
          if (!m.column && m.op !== "count")
            fail("This aggregate requires a column.");
          if (
            ["sum", "avg"].includes(m.op) &&
            !/integer|numeric|double precision/.test(
              table.columns.find((c) => c.name === m.column)?.type || "",
            )
          )
            fail("sum/avg require a numeric column.");
          return `${m.op}(${m.column ? column(m.column) : "*"}) AS ${q(m.name)}`;
        }),
      ].join(",");
      groupSql = groups.length ? ` GROUP BY ${groups.join(",")}` : "";
      orderSql = groups.length
        ? ` ORDER BY ${groups.map((g) => `${g} ASC NULLS LAST`).join(",")}`
        : "";
      if (input.order !== undefined) {
        if (
          !Array.isArray(input.order) ||
          !input.order.length ||
          input.order.length > 3 ||
          new Set(input.order.map((o) => o.column)).size !== input.order.length
        )
          fail("Use 1–3 distinct aggregate ordering fields.");
        for (const order of input.order) {
          object(order, ["column", "descending"]);
          if (
            !names.has(order.column) ||
            (order.descending !== undefined &&
              typeof order.descending !== "boolean")
          )
            fail(
              "Aggregate ordering must name a selected metric or grouping column.",
            );
        }
        const stable = [
          ...input.order,
          ...groupBy
            .filter((g) => !input.order!.some((o) => o.column === g))
            .map((column) => ({ column, descending: false })),
        ];
        orderSql = ` ORDER BY ${stable.map((o) => `${q(o.column)} ${o.descending ? "DESC" : "ASC"} NULLS LAST`).join(",")}`;
      }
    } else {
      if (input.order && (input.orderBy || input.descending !== undefined))
        fail("Use order or legacy orderBy/descending, not both.");
      const order = input.order ?? [
        {
          column: input.orderBy || "created_at",
          descending: input.descending !== false,
        },
      ];
      if (
        !Array.isArray(order) ||
        !order.length ||
        order.length > 3 ||
        new Set(order.map((o) => o.column)).size !== order.length
      )
        fail("Use 1–3 distinct ordering columns.");
      for (const o of order) {
        object(o, ["column", "descending"]);
        column(o.column);
        if (o.descending !== undefined && typeof o.descending !== "boolean")
          fail("Ordering descending must be a boolean.");
      }
      const stable = order.some((o) => o.column === "id")
        ? order
        : [...order, { column: "id", descending: order.at(-1)?.descending }];
      orderSql = ` ORDER BY ${stable.map((o) => `${q(o.column)} ${o.descending ? "DESC" : "ASC"} NULLS LAST`).join(",")}`;
      if (input.after !== undefined) {
        object(
          input.after,
          stable.map((o) => o.column),
        );
        if (
          offset ||
          stable.some(
            (o) =>
              input.after![o.column] == null ||
              table.columns.find((c) => c.name === o.column)?.nullable,
          )
        )
          fail(
            "Cursor pagination requires all non-null ordering fields and no offset.",
          );
        conditions.push(
          `(${stable.map((o, i) => `(${[...stable.slice(0, i).map((prev) => `${q(prev.column)}=${bind(input.after![prev.column])}`), `${q(o.column)}${o.descending ? "<" : ">"}${bind(input.after![o.column])}`].join(" AND ")})`).join(" OR ")})`,
        );
      }
      if (input.include !== undefined) {
        if (
          !Array.isArray(input.include) ||
          !input.include.length ||
          input.include.length > 2
        )
          fail("Use at most two bounded relationship includes.");
        const used = new Set(table.columns.map((c) => c.name));
        selection = input.columns
          ? input.columns.map((c) => `${relation}.${column(c)}`).join(",")
          : `${relation}.*`;
        for (const include of input.include) {
          object(include, [
            "name",
            "table",
            "foreignKey",
            "columns",
            "limit",
            "relation",
          ]);
          appIdentifier(include.name);
          if (used.has(include.name))
            fail("Relationship names must be distinct from selected fields.");
          used.add(include.name);
          if (include.relation === "parent") {
            const parent = schema.tables.find((t) => t.name === include.table),
              ref = table.columns.find(
                (c) => c.name === include.foreignKey,
              )?.references;
            if (
              !parent ||
              parent.viewOf ||
              ref?.table !== parent.name ||
              !(parent.permissions ?? ["select"]).includes("select") ||
              (include.limit !== undefined && include.limit !== 1)
            )
              fail(
                "Parent includes require a declared UUID FK on the current table and limit 1.",
              );
            selection += `, (SELECT to_jsonb(bump_parent_record) FROM (SELECT ${projection(include.columns, parent)} FROM app.${q(parent!.name)} WHERE id=${relation}.${q(include.foreignKey)} LIMIT 1) bump_parent_record) AS ${q(include.name)}`;
            continue;
          }
          if (include.relation !== undefined && include.relation !== "children")
            fail("Choose children or parent relationship direction.");
          const child = schema.tables.find((t) => t.name === include.table),
            ref = child?.columns.find(
              (c) => c.name === include.foreignKey,
            )?.references;
          if (
            !child ||
            child.viewOf ||
            ref?.table !== table.name ||
            ref.column !== "id" ||
            !(child.permissions ?? ["select"]).includes("select")
          )
            fail("Includes require a readable managed child relationship.");
          const childLimit = include.limit ?? 10;
          if (
            !Number.isInteger(childLimit) ||
            childLimit < 1 ||
            childLimit > 20
          )
            fail("A nested relationship returns at most 20 rows per parent.");
          selection += `, (SELECT COALESCE(jsonb_agg(to_jsonb(bump_nested)),'[]'::jsonb) FROM (SELECT ${projection(include.columns, child)} FROM app.${q(child!.name)} WHERE ${q(include.foreignKey)}=${relation}.id ORDER BY created_at DESC,id LIMIT ${childLimit}) bump_nested) AS ${q(include.name)}`;
        }
      }
    }
    sql = `SELECT ${selection} FROM ${relation}${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}${groupSql}${orderSql} LIMIT ${limit} OFFSET ${offset}`;
  } else if (input.action === "insert" || input.action === "update") {
    const fields = entries(input.values, true);
    if (!fields.length) fail("Provide at least one writable field.");
    if (input.action === "insert") {
      if (conditions.length) fail("Inserts do not accept filters.");
      sql = `INSERT INTO ${relation}(${fields.map(([k]) => q(k)).join(",")}) VALUES(${fields.map(([, v]) => bind(v)).join(",")}) RETURNING *`;
    } else
      sql = `UPDATE ${relation} SET ${fields.map(([k, v]) => `${q(k)}=${bind(v)}`).join(",")} WHERE ${conditions.join(" AND ")} RETURNING *`;
  } else
    sql = `DELETE FROM ${relation} WHERE ${conditions.join(" AND ")} RETURNING id`;
  return {
    sql,
    params,
    table: tableName,
    action: input.action,
    expectedAffectedRows: input.expectedAffectedRows,
  };
}
