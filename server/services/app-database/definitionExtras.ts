import { AppDatabaseError, appIdentifier } from "./config.js";
import type {
  AppDatabaseCommand,
  AppDatabaseIndexInput,
} from "../../../src/types/app-database.js";
export const defaultCommands: AppDatabaseCommand[] = [
  "select",
  "insert",
  "update",
  "delete",
];
export function definitionExtras(value: any, columnNames: string[]) {
  const result: {
    permissions?: AppDatabaseCommand[];
    indexes?: AppDatabaseIndexInput[];
    allowGuests?: boolean;
  } = {};
  if (value.allowGuests !== undefined) {
    if (typeof value.allowGuests !== "boolean")
      throw new AppDatabaseError("allowGuests must be a boolean.");
    result.allowGuests = value.allowGuests;
  }
  if (value.permissions !== undefined) {
    if (
      !Array.isArray(value.permissions) ||
      value.permissions.length > 4 ||
      new Set(value.permissions).size !== value.permissions.length ||
      value.permissions.some(
        (command: any) => !defaultCommands.includes(command),
      )
    )
      throw new AppDatabaseError(
        "Choose unique select, insert, update and delete permissions.",
      );
    if (
      value.permissions.some((command: string) => command !== "select") &&
      !value.permissions.includes("select")
    )
      throw new AppDatabaseError(
        "The maintained app client needs select permission for write results and record matching.",
      );
    result.permissions = defaultCommands.filter((command) =>
      value.permissions.includes(command),
    );
  }
  if (value.indexes !== undefined) {
    if (!Array.isArray(value.indexes) || value.indexes.length > 8)
      throw new AppDatabaseError(
        "Use at most eight managed indexes per table.",
      );
    const names = new Set<string>();
    result.indexes = value.indexes.map((index: any) => {
      if (
        !index ||
        typeof index !== "object" ||
        Object.keys(index).some(
          (key) => !["name", "columns", "unique"].includes(key),
        )
      )
        throw new AppDatabaseError(
          "Provide index name, columns and optional unique.",
        );
      const name = appIdentifier(index.name);
      if (
        name.length > 24 ||
        name === "owner" ||
        names.has(name) ||
        !Array.isArray(index.columns) ||
        !index.columns.length ||
        index.columns.length > 4 ||
        new Set(index.columns).size !== index.columns.length ||
        index.columns.some((column: any) => !columnNames.includes(column)) ||
        (index.unique !== undefined && typeof index.unique !== "boolean")
      )
        throw new AppDatabaseError(
          "Choose a distinct index name (up to 24 characters), 1–4 existing columns and a boolean unique flag.",
        );
      names.add(name);
      return {
        name,
        columns: [...index.columns],
        unique: index.unique === true,
      };
    });
  }
  return result;
}
