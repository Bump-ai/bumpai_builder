import { createHash } from "node:crypto";
import type { AppDatabaseTableInput } from "../../../src/types/app-database.js";
import { AppDatabaseError } from "./config.js";
export const referenceName = (table: string, column: string) =>
  `bump_ref_${createHash("sha256").update(`${table}:${column}`).digest("hex").slice(0, 24)}`;
/** Dependency order supports consistent recovery without disabling constraints or RLS. */
export function dependencyOrder(definitions: AppDatabaseTableInput[]) {
  const ordered: AppDatabaseTableInput[] = [],
    visiting = new Set<string>(),
    done = new Set<string>();
  const visit = (table: AppDatabaseTableInput) => {
    if (done.has(table.name)) return;
    if (visiting.has(table.name))
      throw new AppDatabaseError(
        "Cyclic relationships are not supported by managed recovery. Use an acyclic relationship graph.",
      );
    visiting.add(table.name);
    const targets = [
      ...(table.viewOf ? [table.viewOf] : []),
      ...table.columns.flatMap((column) =>
        column.references ? [column.references.table] : [],
      ),
    ];
    for (const name of targets) {
      const target = definitions.find((table) => table.name === name);
      if (!target || target.viewOf)
        throw new AppDatabaseError(
          "Relationships and views must reference an existing base table.",
        );
      visit(target);
    }
    visiting.delete(table.name);
    done.add(table.name);
    ordered.push(table);
  };
  definitions.forEach(visit);
  return ordered;
}
