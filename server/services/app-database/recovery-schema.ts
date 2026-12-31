import type { AppDatabaseTableInput } from "../../../src/types/app-database.js";
import { ruleDependencies } from "./policies.js";
import { AppDatabaseError } from "./config.js";
/** Policy write/read cycles can be valid. Keep each strongly connected component in one normal managed migration. */
export function recoveryMigrationBatches(definitions: AppDatabaseTableInput[]) {
  const byName = new Map(definitions.map((t) => [t.name, t])),
    indices = new Map<string, number>(),
    low = new Map<string, number>(),
    stack: string[] = [],
    onStack = new Set<string>(),
    components: AppDatabaseTableInput[][] = [];
  let sequence = 0;
  const visit = (name: string) => {
    indices.set(name, sequence);
    low.set(name, sequence++);
    stack.push(name);
    onStack.add(name);
    const table = byName.get(name)!;
    const targets = [
      ...ruleDependencies(table.rules),
      ...(table.viewOf ? [table.viewOf] : []),
      ...table.columns.flatMap((c) =>
        c.references ? [c.references.table] : [],
      ),
    ];
    for (const target of targets) {
      if (!byName.has(target))
        throw new AppDatabaseError(
          "Recovery schema has an unknown dependency.",
        );
      if (!indices.has(target)) {
        visit(target);
        low.set(name, Math.min(low.get(name)!, low.get(target)!));
      } else if (onStack.has(target))
        low.set(name, Math.min(low.get(name)!, indices.get(target)!));
    }
    if (low.get(name) === indices.get(name)) {
      const component: AppDatabaseTableInput[] = [];
      let item: string;
      do {
        item = stack.pop()!;
        onStack.delete(item);
        component.push(byName.get(item)!);
      } while (item !== name);
      components.push(component);
    }
  };
  definitions.forEach((t) => {
    if (!indices.has(t.name)) visit(t.name);
  });
  const batches: AppDatabaseTableInput[][] = [];
  for (const component of components) {
    if (
      component.length > 8 ||
      Buffer.byteLength(JSON.stringify(component)) > 131072
    )
      throw new AppDatabaseError(
        "A connected recovery schema exceeds the managed migration budget. Export and reconcile the schema before restoring.",
        "APP_DATABASE_RECOVERY_INCOMPATIBLE",
        409,
      );
    const previous = batches.at(-1);
    if (
      previous &&
      previous.length + component.length <= 8 &&
      Buffer.byteLength(JSON.stringify([...previous, ...component])) <= 131072
    )
      previous.push(...component);
    else batches.push([...component]);
  }
  return batches;
}
