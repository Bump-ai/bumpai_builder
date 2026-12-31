import type { AppDatabaseColumnInput } from "../../../src/types/app-database.js";
import { AppDatabaseError, quoteIdentifier as q } from "./config.js";
import { scalar, policyLiteral } from "./policies.js";
import { createHash } from "node:crypto";
export const columnOptions = [
  "default",
  "allowedValues",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "onUpdate",
  "accountReference",
] as const;
export function columnExtras(
  input: any,
  type: string,
  nullable: boolean,
): Partial<AppDatabaseColumnInput> {
  const result: Partial<AppDatabaseColumnInput> = {};
  if (input.onUpdate !== undefined) {
    if (
      input.onUpdate !== "now" ||
      type !== "timestamp" ||
      nullable ||
      input.default?.generated !== "now"
    )
      throw new AppDatabaseError(
        "onUpdate:'now' requires a non-null timestamp with default:{generated:'now'}. PostgreSQL manages this field; omit it from writable lists and app writes.",
      );
    result.onUpdate = "now";
  }
  if (input.accountReference !== undefined) {
    const ref = input.accountReference;
    const explicit =
      ref &&
      typeof ref === "object" &&
      !Array.isArray(ref) &&
      Object.keys(ref).length === 1 &&
      ["restrict", "set_null"].includes(ref.onDelete);
    if (
      (ref !== true && !explicit) ||
      type !== "text" ||
      (!nullable && (!explicit || ref.onDelete !== "restrict")) ||
      input.references
    )
      throw new AppDatabaseError(
        "Native account references require text and no app-table reference. true (or {onDelete:'set_null'}) is optional/nullable; {onDelete:'restrict'} preserves required links and blocks referenced account deletion or incompatible recovery.",
      );
    result.accountReference = ref;
    if (input.default !== undefined && input.default !== null)
      throw new AppDatabaseError(
        "Native account links cannot have a static account-ID default. Use the trusted native identity plus an explicit access policy.",
      );
  }
  const valid = (v: unknown) =>
    v === null
      ? nullable
      : type === "text"
        ? typeof v === "string" && scalar(v)
        : type === "boolean"
          ? typeof v === "boolean"
          : ["number", "integer", "decimal"].includes(type)
            ? typeof v === "number" &&
              Number.isFinite(v) &&
              (type !== "integer" || Number.isInteger(v))
            : type === "uuid"
              ? typeof v === "string" && /^[a-f\d-]{36}$/i.test(v)
              : type === "timestamp"
                ? typeof v === "string" &&
                  /^\d{4}-\d{2}-\d{2}T/.test(v) &&
                  Number.isFinite(Date.parse(v))
                : scalar(v);
  if (Object.hasOwn(input, "default")) {
    const v = input.default;
    const now =
      type === "timestamp" &&
      v &&
      typeof v === "object" &&
      Object.keys(v).length === 1 &&
      v.generated === "now";
    if (!now && !valid(v))
      throw new AppDatabaseError(
        "Column default must match its type/nullability; timestamps may use {generated:'now'}.",
      );
    result.default = v;
  }
  if (input.allowedValues !== undefined) {
    if (
      !Array.isArray(input.allowedValues) ||
      input.allowedValues.length < 1 ||
      input.allowedValues.length > 32 ||
      !["text", "integer", "decimal", "number", "boolean"].includes(type) ||
      !input.allowedValues.every((v: unknown) => v !== null && valid(v)) ||
      new Set(input.allowedValues).size !== input.allowedValues.length
    )
      throw new AppDatabaseError(
        "allowedValues requires 1–32 distinct non-null values matching a scalar column type.",
      );
    result.allowedValues = [...input.allowedValues];
  }
  for (const key of ["minimum", "maximum"] as const)
    if (input[key] !== undefined) {
      if (
        !["integer", "decimal", "number"].includes(type) ||
        typeof input[key] !== "number" ||
        !Number.isFinite(input[key])
      )
        throw new AppDatabaseError(
          "Numeric range constraints require finite numbers and numeric columns.",
        );
      result[key] = input[key];
    }
  if (
    result.minimum !== undefined &&
    result.maximum !== undefined &&
    result.minimum > result.maximum
  )
    throw new AppDatabaseError("minimum must not exceed maximum.");
  for (const key of ["minLength", "maxLength"] as const) {
    if (input[key] === undefined) continue;
    if (
      type !== "text" ||
      !Number.isInteger(input[key]) ||
      input[key] < 0 ||
      input[key] > 1048576
    )
      throw new AppDatabaseError(
        "Text length bounds require text columns and integers from 0 to 1048576 (PostgreSQL characters).",
      );
    result[key] = input[key];
  }
  if (
    result.minLength !== undefined &&
    result.maxLength !== undefined &&
    result.minLength > result.maxLength
  )
    throw new AppDatabaseError("minLength must not exceed maxLength.");
  if (typeof result.default === "string" && type === "text") {
    const length = Array.from(result.default).length;
    if (
      (result.minLength !== undefined && length < result.minLength) ||
      (result.maxLength !== undefined && length > result.maxLength)
    )
      throw new AppDatabaseError(
        "Column default conflicts with its text length constraints.",
      );
  }
  if (
    result.default != null &&
    typeof result.default !== "object" &&
    ((result.allowedValues && !result.allowedValues.includes(result.default)) ||
      (typeof result.default === "number" &&
        ((result.minimum !== undefined && result.default < result.minimum) ||
          (result.maximum !== undefined && result.default > result.maximum))))
  )
    throw new AppDatabaseError(
      "Column default conflicts with its constraints.",
    );
  return result;
}
export const defaultSql = (column: AppDatabaseColumnInput) =>
  column.default === undefined
    ? ""
    : column.type === "json" && column.default !== null
      ? ` DEFAULT ${policyLiteral(JSON.stringify(column.default))}::jsonb`
      : ` DEFAULT ${column.default && typeof column.default === "object" ? "now()" : policyLiteral(column.default)}`;
export function constraintSql(table: string, column: AppDatabaseColumnInput) {
  const conditions = [
    column.allowedValues
      ? `${q(column.name)} IN (${column.allowedValues.map(policyLiteral).join(",")})`
      : "",
    column.minimum !== undefined ? `${q(column.name)}>=${column.minimum}` : "",
    column.maximum !== undefined ? `${q(column.name)}<=${column.maximum}` : "",
    column.minLength !== undefined
      ? `char_length(${q(column.name)})>=${column.minLength}`
      : "",
    column.maxLength !== undefined
      ? `char_length(${q(column.name)})<=${column.maxLength}`
      : "",
  ].filter(Boolean);
  return conditions.length
    ? {
        name: `bump_check_${createHash("sha256").update(`${table}:${column.name}`).digest("hex").slice(0, 24)}`,
        expression: conditions.join(" AND "),
      }
    : undefined;
}
export const accountReferenceName = (table: string, column: string) =>
  `bump_account_${createHash("sha256").update(`${table}:${column}`).digest("hex").slice(0, 24)}`;
export const accountReferenceIndex = (table: string, column: string) =>
  `bump_account_idx_${createHash("sha256").update(`${table}:${column}`).digest("hex").slice(0, 24)}`;
export const accountDeletion = (
  column: Pick<AppDatabaseColumnInput, "accountReference">,
) =>
  typeof column.accountReference === "object" &&
  column.accountReference.onDelete === "restrict"
    ? "restrict"
    : "set_null";
