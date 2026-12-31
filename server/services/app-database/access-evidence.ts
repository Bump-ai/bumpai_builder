import type {
  AppDatabaseAccessExpectation,
  AppDatabaseSchema,
} from "../../../src/types/app-database.js";
export type AccessActor = AppDatabaseAccessExpectation["actor"];
export interface ObservedAccessCase {
  name: string;
  table: string;
  action: string;
  passed: boolean;
  observed: "denied" | number;
  actor: AccessActor;
  allowed: boolean;
  scenario?: string;
}
export const scenarioKey = (
  c: Pick<
    ObservedAccessCase,
    "table" | "action" | "actor" | "allowed" | "scenario"
  >,
) => JSON.stringify([c.table, c.action, c.actor, c.allowed, c.scenario || ""]);
export function fixtureActor(
  actor: string | null,
  owner: string | undefined,
  guests: Set<string>,
): AccessActor {
  if (actor === null) return "anonymous";
  const own = owner === undefined || owner === actor;
  return guests.has(actor)
    ? own
      ? "guest_owner"
      : "guest_other"
    : own
      ? "owner"
      : "other_member";
}
export function summarizeAccessReports(
  records: { report: { version?: number; cases: ObservedAccessCase[] } }[],
) {
  const commands = new Map<
    string,
    { table: string; action: string; passed: boolean }
  >();
  const identities = new Map<
    string,
    { table: string; action: string; actor: AccessActor; passed: boolean }
  >();
  const scenarios = new Map<string, ObservedAccessCase>();
  for (const { report } of records) {
    if (report.version !== 2) continue;
    const batch = new Map<
      string,
      typeof commands extends Map<string, infer V> ? V : never
    >();
    const identityBatch = new Map<
      string,
      { table: string; action: string; actor: AccessActor; passed: boolean }
    >();
    const scenarioBatch = new Map<string, ObservedAccessCase>();
    for (const c of report.cases) {
      const command = `${c.table}:${c.action}`,
        identity = `${command}:${c.actor}`,
        scenario = JSON.stringify([
          c.table,
          c.action,
          c.actor,
          c.scenario === undefined
            ? ["case", c.name]
            : ["scenario", c.scenario],
        ]);
      batch.set(command, {
        table: c.table,
        action: c.action,
        passed: c.passed && (batch.get(command)?.passed ?? true),
      });
      identityBatch.set(identity, {
        table: c.table,
        action: c.action,
        actor: c.actor,
        passed: c.passed && (identityBatch.get(identity)?.passed ?? true),
      });
      scenarioBatch.set(scenario, {
        ...c,
        passed: c.passed && (scenarioBatch.get(scenario)?.passed ?? true),
      });
    }
    for (const [key, value] of batch) commands.set(key, value);
    for (const [key, value] of identityBatch) identities.set(key, value);
    for (const [key, value] of scenarioBatch) scenarios.set(key, value);
  }
  return {
    coverage: [...commands.values()],
    identities: [...identities.values()],
    scenarios: [...scenarios.values()],
  };
}
export function missingScenarioTests(
  schema: AppDatabaseSchema,
  evidence: {
    identities?: {
      table: string;
      action: string;
      actor: AccessActor;
      passed: boolean;
    }[];
    scenarios?: ObservedAccessCase[];
  } | null,
) {
  const missing: string[] = [];
  for (const table of schema.tables) {
    for (const c of evidence?.scenarios?.filter(
      (c) => c.table === table.name && !c.passed,
    ) || [])
      missing.push(
        `${table.name}:${c.action}:${c.actor}:failed:${c.scenario || c.name}`,
      );
    for (const action of ["select", "insert", "update", "delete"] as const) {
      if (
        !(
          table.permissions ?? ["select", "insert", "update", "delete"]
        ).includes(action)
      )
        continue;
      const actors: AccessActor[] =
        action === "insert"
          ? ["owner", "anonymous"]
          : ["owner", "other_member", "anonymous"];
      if (table.allowGuests)
        actors.push(
          "guest_owner",
          ...(action === "insert" ? [] : ["guest_other" as const]),
        );
      for (const actor of actors)
        if (
          !evidence?.identities?.some(
            (c) =>
              c.table === table.name &&
              c.action === action &&
              c.actor === actor &&
              c.passed,
          )
        )
          missing.push(`${table.name}:${action}:${actor}`);
    }
    for (const expected of schema.accessReview?.expectations.filter(
      (e) => e.table === table.name,
    ) || []) {
      if (
        !evidence?.scenarios?.some(
          (c) => c.passed && scenarioKey(c) === scenarioKey(expected),
        )
      )
        missing.push(
          `${table.name}:${expected.action}:${expected.actor}:${expected.allowed ? "allow" : "deny"}:${expected.scenario || ""}`,
        );
    }
  }
  return missing;
}
