import type { AppDatabaseTable } from "../../../src/types/app-database.js";
import {
  AppDatabaseError,
  appIdentifier,
  quoteIdentifier as q,
} from "./config.js";
import { assertDatabaseVerified } from "./schema.js";
import { boundedQuery, withProjectTransaction } from "./postgres.js";

export type GridFilter = {
  column: string;
  operator:
    | "eq"
    | "ne"
    | "contains"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "is_null"
    | "not_null";
  value?: unknown;
};
export interface GridRequest {
  page?: number;
  perPage?: number;
  orderBy?: string;
  descending?: boolean;
  filters?: GridFilter[];
  columns?: string[];
}
export function gridPlan(table: AppDatabaseTable, input: GridRequest = {}) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) =>
        ![
          "page",
          "perPage",
          "orderBy",
          "descending",
          "filters",
          "columns",
        ].includes(key),
    )
  )
    throw new AppDatabaseError("Provide supported table controls.");
  const page = input.page ?? 1,
    perPage = input.perPage ?? 50,
    orderBy = input.orderBy ?? "created_at";
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 1000 ||
    ![10, 25, 50, 100].includes(perPage) ||
    (page - 1) * perPage > 10000 ||
    (input.descending !== undefined && typeof input.descending !== "boolean")
  )
    throw new AppDatabaseError("Choose a valid page, page size and ordering.");
  const column = (name: string) => {
    appIdentifier(name);
    const found = table.columns.find((column) => column.name === name);
    if (!found) throw new AppDatabaseError("Column not found.");
    return found;
  };
  column(orderBy);
  const columns = input.columns ?? table.columns.map((column) => column.name);
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    columns.length > 35 ||
    new Set(columns).size !== columns.length
  )
    throw new AppDatabaseError("Choose valid distinct columns.");
  columns.forEach(column);
  const filters = input.filters ?? [],
    parameters: unknown[] = [];
  if (
    !Array.isArray(filters) ||
    filters.length > 8 ||
    Buffer.byteLength(JSON.stringify(filters)) > 8192
  )
    throw new AppDatabaseError("Use at most eight bounded filters.");
  const clauses = filters.map((filter) => {
    if (
      !filter ||
      typeof filter !== "object" ||
      Object.keys(filter).some(
        (key) => !["column", "operator", "value"].includes(key),
      )
    )
      throw new AppDatabaseError("Invalid table filter.");
    const field = column(filter.column),
      name = q(field.name),
      op = filter.operator;
    if (op === "is_null" || op === "not_null")
      return `${name} IS ${op === "not_null" ? "NOT " : ""}NULL`;
    if (
      !["eq", "ne", "contains", "gt", "gte", "lt", "lte"].includes(op) ||
      filter.value === undefined ||
      filter.value === null
    )
      throw new AppDatabaseError(
        "Choose a filter operator and value; use Is null for empty values.",
      );
    let value = filter.value;
    if (op === "contains") {
      if (field.type !== "text" || typeof value !== "string")
        throw new AppDatabaseError("Contains is supported for text columns.");
      value = `%${value.replace(/[\\%_]/g, "\\$&")}%`;
    } else if (field.type === "boolean") {
      if (
        !["eq", "ne"].includes(op) ||
        ![true, false, "true", "false"].includes(value as any)
      )
        throw new AppDatabaseError(
          "Choose true or false and equals/not equals.",
        );
      value = value === true || value === "true";
    } else if (field.type === "jsonb") {
      if (!["eq", "ne"].includes(op))
        throw new AppDatabaseError("JSON supports equals and not equals.");
      value = JSON.stringify(value);
    } else if (/integer|double precision|numeric/.test(field.type)) {
      if (
        !["number", "string"].includes(typeof value) ||
        !String(value).trim() ||
        !Number.isFinite(Number(value))
      )
        throw new AppDatabaseError("Provide a finite numeric filter value.");
    } else if (typeof value !== "string")
      throw new AppDatabaseError("Provide a text filter value.");
    parameters.push(value);
    return `${name} ${{ eq: "=", ne: "<>", contains: "ILIKE", gt: ">", gte: ">=", lt: "<", lte: "<=" }[op]} $${parameters.length}${op === "contains" ? " ESCAPE E'\\\\'" : ""}`;
  });
  return {
    page,
    perPage,
    parameters,
    columns,
    where: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "",
    order: ` ORDER BY ${q(orderBy)} ${input.descending === false ? "ASC" : "DESC"}${orderBy === "id" ? "" : ",id"}`,
  };
}
export async function readGrid(
  projectId: string,
  name: string,
  input: GridRequest = {},
) {
  const table = (await assertDatabaseVerified(projectId)).tables.find(
    (table) => table.name === appIdentifier(name),
  );
  if (!table)
    throw new AppDatabaseError(
      "Table not found.",
      "APP_DATABASE_TABLE_NOT_FOUND",
      404,
    );
  const plan = gridPlan(table, input);
  return withProjectTransaction(
    projectId,
    "manager",
    async (client) => {
      const total = Number(
        (
          await client.query(
            `SELECT count(*) AS total FROM app.${q(table.name)}${plan.where}`,
            plan.parameters,
          )
        ).rows[0].total,
      );
      const result = await boundedQuery(
        client,
        `SELECT ${plan.columns.map(q).join(",")}${table.viewOf?'':',id AS bump_record_id,xmin::text AS bump_record_version'} FROM app.${q(table.name)}${plan.where}${plan.order} LIMIT ${plan.perPage} OFFSET ${(plan.page - 1) * plan.perPage}`,
        plan.parameters,
        100,
      );
      const versions:Record<string,string>={};
      if(!table.viewOf)for(const row of result.rows){versions[row.bump_record_id]=row.bump_record_version;delete row.bump_record_id;delete row.bump_record_version;}
      return {
        versions,
        rows: result.rows,
        columns: plan.columns,
        rowCount: result.rows.length,
        total,
        page: plan.page,
        perPage: plan.perPage,
        truncated: false,
      };
    },
    undefined,
    true,
    "REPEATABLE READ",
  );
}
export const csvCell = (value: unknown) => {
  let text =
    value == null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
let exporting = false;
export async function exportGrid(
  projectId: string,
  name: string,
  input: GridRequest = {},
) {
  if (exporting)
    throw new AppDatabaseError(
      "Another export is running. Retry shortly.",
      "APP_DATABASE_BUSY",
      503,
    );
  exporting = true;
  try {
    const table = (await assertDatabaseVerified(projectId)).tables.find(
      (table) => table.name === appIdentifier(name),
    );
    if (!table) throw new AppDatabaseError("Table not found.");
    const plan = gridPlan(table, input);
    return await withProjectTransaction(
      projectId,
      "manager",
      async (client) => {
        const result = await boundedQuery(
          client,
          `SELECT ${plan.columns.map(q).join(",")} FROM app.${q(table.name)}${plan.where}${plan.order} LIMIT 10001`,
          plan.parameters,
          10001,
          8 * 1024 * 1024,
          100,
        );
        if (result.rows.length > 10000)
          throw new AppDatabaseError(
            "This selection exceeds 10,000 rows. Narrow the filters or use a background export.",
          );
        const csv = [
          plan.columns.map(csvCell).join(","),
          ...result.rows.map((row) =>
            plan.columns.map((column) => csvCell(row[column])).join(","),
          ),
        ].join("\r\n");
        if (Buffer.byteLength(csv) > 12 * 1024 * 1024)
          throw new AppDatabaseError(
            "The CSV is too large. Narrow the filters or use a background export.",
          );
        return {
          csv,
          rowCount: result.rows.length,
          scope: "all_filtered_rows" as const,
        };
      },
      undefined,
      true,
      "REPEATABLE READ",
    );
  } finally {
    exporting = false;
  }
}
