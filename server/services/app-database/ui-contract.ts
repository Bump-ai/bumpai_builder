import { createHash } from "node:crypto";
import { AppDatabaseError } from "./config.js";
import { compileQuery } from "./query.js";
import type { AppDatabaseSchema } from "../../../src/types/app-database.js";
export const UI_TEST_FILE = "bump-ui-tests.json";
/** Collect independent, mechanical response contradictions before deeper validation. */
export function uiContractPreflight(value: unknown): string[] {
  const input=value as any,issues:string[]=[];
  if(!Array.isArray(input?.flows))return issues;
  input.flows.slice(0,4).forEach((flow:any,i:number)=>{
    if(!Array.isArray(flow?.requests))return;
    flow.requests.slice(0,24).forEach((request:any,j:number)=>{
      if(!request||typeof request!=="object")return;
      const path=`flows[${i}].requests[${j}]`,status=request.status??200;
      if(status!==200&&(request.rows!==undefined||request.result!==undefined||request.results!==undefined))issues.push(`${path}: expected errors omit rows/result/results.`);
      if(status!==200)return;
      if(request.query?.action==="transaction"&&Array.isArray(request.query.steps))request.query.steps.slice(0,8).forEach((step:any,k:number)=>{
        const rows=request.results?.[k];
        if(step?.expectedAffectedRows!==undefined&&Array.isArray(rows)&&step.expectedAffectedRows!==rows.length)issues.push(`${path}.results[${k}]: returned row count must equal steps[${k}].expectedAffectedRows.`);
      });
      else if(request.query?.expectedAffectedRows!==undefined&&Array.isArray(request.rows)&&request.query.expectedAffectedRows!==request.rows.length)issues.push(`${path}.rows: return the affected fixture names, including for DELETE; expectedAffectedRows is ${request.query.expectedAffectedRows}.`);
    });
  });
  return issues.slice(0,24);
}
const fail = (message: string): never => {
  throw new AppDatabaseError(
    `${UI_TEST_FILE}: ${message} Fetch get_app_database_capabilities(topic:ui-testing).`,
    "APP_DATABASE_UI_TEST_INVALID",
    409,
  );
};
const keys = (value: any, names: string[]) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !names.includes(k))
  )
    fail("Use only the documented contract fields.");
};
const name = (value: any) =>
  typeof value === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(value);
const hash = (value: string) =>
  createHash("sha256")
    .update("bump-ui-synthetic-v1:" + value)
    .digest("hex");
const roles = new Set([
  "button",
  "link",
  "textbox",
  "spinbutton",
  "checkbox",
  "combobox",
  "heading",
  "alert",
  "status",
  "dialog",
  "option",
  "listbox",
  "menuitem",
  "tab",
  "switch",
  "radio",
  "article",
  "row",
  "cell",
  "region",
  "listitem",
]);
const route = (value: any, fixtures: Map<string, any>) => {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.length > 1000 ||
    /[\\\r\n]/.test(value)
  )
    fail("Journey paths must be relative to the isolated preview origin.");
  const resolved = value.replace(
    /<fixture:([a-z][a-z0-9_]*)>/g,
    (_s: string, key: string) =>
      fixtures.get(key)?.row.id ?? fail("Unknown path fixture."),
  );
  if (
    new URL(resolved, "http://127.0.0.1:5174").origin !==
    "http://127.0.0.1:5174"
  )
    fail("External navigation is forbidden.");
  return resolved;
};
/** Declarative client-contract tests. Never a customer-data or SQL authorization grant. */
export function validateDatabaseUiContract(
  input: unknown,
  projectId: string,
  origin: string,
  schema: AppDatabaseSchema,
  usage: { table: string; actions: string[] }[] = schema.tables.map((t) => ({
    table: t.name,
    actions: t.permissions ?? ["select", "insert", "update", "delete"],
  })),
) {
  const c = input as any;
  keys(c, ["version", "clock", "actors", "fixtures", "flows"]);
  if (
    c.version !== 1 ||
    !Array.isArray(c.actors) ||
    c.actors.length > 4 ||
    !c.actors.every(name) ||
    new Set(c.actors).size !== c.actors.length ||
    !Array.isArray(c.fixtures) ||
    !c.fixtures.length ||
    c.fixtures.length > 32 ||
    !Array.isArray(c.flows) ||
    !c.flows.length ||
    c.flows.length > 4 ||
    Buffer.byteLength(JSON.stringify(c)) > 65536
  )
    fail(
      "Use version:1, up to four distinct actor names, 1–32 synthetic fixtures and 1–4 flows, at most 64 KiB.",
    );
  const clock = c.clock ?? "2030-01-15T12:00:00.000Z";
  if (typeof clock !== "string" || !Number.isFinite(Date.parse(clock)))
    fail("clock must be a fixed ISO timestamp.");
  const actors: Record<string, any> = Object.fromEntries(
    c.actors.map((a: string) => [
      a,
      {
        id: hash(projectId + ":actor:" + a).slice(0, 24),
        name: "UI " + a,
        email: a + "@example.test",
        methods: ["email"],
        verified: true,
        isAnonymous: false,
      },
    ]),
  );
  const fixtures = new Map<string, any>();
  for (const f of c.fixtures) {
    keys(f, ["name", "table", "actor", "values"]);
    if (
      !name(f.name) ||
      fixtures.has(f.name) ||
      !actors[f.actor] ||
      !schema.tables.some((t) => t.name === f.table && !t.viewOf)
    )
      fail(
        "Fixtures need distinct names, a declared signed-in actor and a real base table.",
      );
    const h = hash(projectId + ":fixture:" + f.name);
    fixtures.set(f.name, {
      ...f,
      row: {
        id: `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`,
      },
    });
  }
  const resolve = (value: any, depth = 0): any => {
    if (depth > 12) fail("Fixture references exceed twelve levels.");
    if (!value || typeof value !== "object") return value;
    if (!Array.isArray(value) && Object.keys(value).length === 1) {
      if ("literal" in value) return structuredClone(value.literal);
      if ("actor" in value)
        return actors[value.actor]?.id ?? fail("Unknown actor reference.");
      if ("fixture" in value)
        return (
          fixtures.get(value.fixture)?.row.id ??
          fail("Unknown fixture reference.")
        );
    }
    return Array.isArray(value)
      ? value.map((v) => resolve(v, depth + 1))
      : Object.fromEntries(
          Object.entries(value).map(([k, v]) => [k, resolve(v, depth + 1)]),
        );
  };
  for (const f of fixtures.values()) {
    keys(f.values, Object.keys(f.values || {}));
    const values = resolve(f.values);
    compileQuery({ table: f.table, action: "insert", values }, schema);
    const table = schema.tables.find((t) => t.name === f.table)!;
    f.row = { ...f.row, created_at: clock, user_id: actors[f.actor].id };
    for (const column of table.columns) {
      if (["id", "user_id", "created_at"].includes(column.name)) continue;
      let value = values[column.name];
      if (value === undefined)
        value =
          column.default &&
          typeof column.default === "object" &&
          "generated" in column.default
            ? clock
            : (column.default ?? (column.nullable ? null : undefined));
      if (value === undefined) fail(`Fixture ${f.name} needs ${column.name}.`);
      if (column.type === "numeric" && value !== null) value = String(value);
      if (value !== null && column.type === "timestamp with time zone") {
        if (!Number.isFinite(Date.parse(value)))
          fail(`Fixture ${f.name} needs a valid timestamp.`);
        value = new Date(value).toISOString();
      }
      f.row[column.name] = value;
    }
  }
  const usedActors = new Set<any>(),
    seenFlows = new Set<string>(),
    reads = new Set<string>(),
    writes = new Set<string>(),
    commands = new Set<string>();
  const flows = c.flows.map((flow: any) => {
    keys(flow, ["name", "actor", "path", "requests", "steps"]);
    if (
      typeof flow.name !== "string" ||
      !flow.name.trim() ||
      flow.name.length > 100 ||
      seenFlows.has(flow.name) ||
      (flow.actor !== null && !actors[flow.actor]) ||
      !Array.isArray(flow.requests) ||
      !flow.requests.length ||
      flow.requests.length > 24 ||
      !Array.isArray(flow.steps) ||
      !flow.steps.length ||
      flow.steps.length > 32
    )
      fail(
        "Flows need a unique name, actor (declared name or null), relative path, 1–24 requests and 1–32 UI steps.",
      );
    seenFlows.add(flow.name);
    usedActors.add(flow.actor);
    const requests = flow.requests.map((r: any) => {
      keys(r, ["query", "rows", "result", "results", "status", "repeat"]);
      const query = resolve(r.query);
      const transaction = query?.action === "transaction";
      if (transaction) {
        keys(query, ["action", "key", "steps"]);
        if (
          typeof query.key !== "string" ||
          !/^[a-zA-Z0-9_-]{16,80}$/.test(query.key) ||
          !Array.isArray(query.steps) ||
          !query.steps.length ||
          query.steps.length > 8
        )
          fail(
            "Transaction UI requests need a valid example key and 1–8 steps. Actual generated keys are matched by format, not literal value.",
          );
      } else compileQuery(query, schema);
      if (r.rows !== undefined && r.result !== undefined)
        fail("Choose fixture rows OR a literal aggregate result.");
      const status = r.status ?? 200;
      if (
        ![200, 400, 401, 403, 409].includes(status) ||
        !Number.isInteger(r.repeat ?? 1) ||
        (r.repeat ?? 1) < 1 ||
        (r.repeat ?? 1) > 5
      )
        fail("Invalid scripted status/repeat.");
      if (
        status !== 200 &&
        (r.rows !== undefined ||
          r.result !== undefined ||
          r.results !== undefined)
      )
        fail("Expected error responses must not contain data.");
      let rows: any[] = [];
      const effects: any[] = [];
      const fixtureRows = (q: any, names: any) => {
        if (!Array.isArray(names) || names.length > 100)
          fail("Response rows must be a bounded fixture-name list.");
        const table = schema.tables.find((t) => t.name === q.table)!;
        const columns = q.columns ?? table.columns.map((c) => c.name);
        const values = Object.fromEntries(
          Object.entries(q.values ?? {}).map(([key, value]) => {
            const column = table.columns.find((c) => c.name === key)!;
            return [
              key,
              value !== null && column.type === "numeric"
                ? String(value)
                : value !== null && column.type === "timestamp with time zone"
                  ? new Date(value as string).toISOString()
                  : value,
            ];
          }),
        );
        const refs: string[] = [];
        const output = names.map((key: any) => {
          const f = fixtures.get(key),
            table = schema.tables.find((t) => t.name === q.table)!;
          if (!f || !table || ![table.name, table.viewOf].includes(f.table))
            fail("Response rows must name fixtures of the queried table/base.");
          if (q.action === "insert" && flow.actor !== f.actor)
            fail("Scripted INSERT authorship must match its synthetic caller.");
          refs.push(f.row.id);
          const snapshot = {
            ...f.row,
            ...(["insert", "update"].includes(q.action) ? values : {}),
          };
          const row = Object.fromEntries(
            columns.map((k: string) => [k, snapshot[k]]),
          );
          return q.action === "delete" ? { id: f.row.id } : row;
        });
        effects.push({
          action: q.action,
          refs,
          columns,
          values,
          ...(q.action === "update"
            ? {
                managed: table.columns
                  .filter((c) => c.onUpdate === "now")
                  .map((c) => c.name),
              }
            : {}),
        });
        return output;
      };
      if (transaction) {
        const results: any[] = [];
        if (
          status === 200 &&
          (!Array.isArray(r.results) ||
            r.results.length !== query.steps.length ||
            r.rows !== undefined ||
            r.result !== undefined)
        )
          fail(
            "A successful transaction needs results:[[fixtureNames],...] for each step.",
          );
        query.steps.forEach((step: any, index: number) => {
          if (
            step.action !== "select" &&
            ![0, 1].includes(step.expectedAffectedRows)
          )
            fail("Transaction writes require expectedAffectedRows.");
          const resolved = JSON.parse(JSON.stringify(step), (_k, v) => {
            if (
              v &&
              typeof v === "object" &&
              !Array.isArray(v) &&
              "step" in v
            ) {
              if (
                Object.keys(v).some((k) => !["step", "field"].includes(k)) ||
                v.field !== "id" ||
                !Number.isInteger(v.step) ||
                v.step < 0 ||
                v.step >= index
              )
                fail(
                  "Transaction references must name an earlier single-row id.",
                );
              return status === 200
                ? results[v.step]?.rows.length === 1
                  ? results[v.step].rows[0].id
                  : fail("Referenced transaction result must have one row.")
                : "00000000-0000-4000-8000-000000000000";
            }
            return v;
          });
          compileQuery(resolved, schema);
          if (status === 200) {
            const stepRows = fixtureRows(resolved, r.results[index]);
            if (
              resolved.expectedAffectedRows !== undefined &&
              resolved.expectedAffectedRows !== stepRows.length
            )
              fail("Scripted transaction row count violates its precondition.");
            results.push({ rows: stepRows, rowCount: stepRows.length });
            if (step.action === "select" && stepRows.length)
              reads.add(step.table);
            if (step.action !== "select") writes.add(step.table);
            commands.add(step.table + ":" + step.action);
          }
        });
        return {
          query,
          status,
          repeat: r.repeat ?? 1,
          effects,
          body:
            status === 200
              ? { replayed: false, results }
              : {
                  error: "Synthetic denied request.",
                  code: "UI_TEST_EXPECTED_DENIAL",
                },
        };
      }
      if (r.results !== undefined) fail("results is only for transactions.");
      if (status === 200) {
        if (r.result !== undefined) {
          if (
            !query.aggregate ||
            !Array.isArray(r.result) ||
            r.result.length > 100
          )
            fail("Literal results are reserved for bounded aggregate output.");
          rows = resolve(r.result);
        } else {
          if (!Array.isArray(r.rows) || r.rows.length > 100)
            fail(
              "Successful requests need rows:[fixtureName,...] (or aggregate result).",
            );
          rows = fixtureRows(query, r.rows);
        }
        if (query.action === "select" && rows.length) reads.add(query.table);
        if (query.action !== "select") writes.add(query.table);
        if (
          query.expectedAffectedRows !== undefined &&
          query.expectedAffectedRows !== rows.length
        )
          fail(
            "A successful scripted mutation must satisfy its row-count precondition.",
          );
        commands.add(query.table + ":" + query.action);
      }
      return {
        query,
        status,
        repeat: r.repeat ?? 1,
        effects,
        body:
          status === 200
            ? { rows, rowCount: rows.length }
            : {
                error: "Synthetic denied request.",
                code: "UI_TEST_EXPECTED_DENIAL",
              },
      };
    });
    const steps = flow.steps.map((step: any) => {
      keys(step, ["action", "role", "name", "label", "text", "value", "path"]);
      if (step.action === "confirm") {
        if (
          typeof step.value !== "boolean" ||
          Object.keys(step).some((k) => !["action", "value"].includes(k))
        )
          fail("Confirm requires only a boolean value.");
        return { action: "confirm", value: step.value };
      }
      if (["reload", "navigate"].includes(step.action)) {
        if (Object.keys(step).some((k) => !["action", "path"].includes(k)))
          fail("Navigation steps accept only a path.");
        return step.action === "reload"
          ? { action: "reload" }
          : { action: "navigate", path: route(step.path, fixtures) };
      }
      if (
        !["click", "fill", "select", "check", "visible", "hidden"].includes(
          step.action,
        )
      )
        fail("Unknown semantic UI action.");
      const selectors =
        Number(step.role !== undefined) +
        Number(step.label !== undefined) +
        Number(step.text !== undefined);
      if (
        selectors !== 1 ||
        (step.role !== undefined &&
          (!roles.has(step.role) || typeof step.name !== "string")) ||
        (step.label !== undefined && typeof step.label !== "string") ||
        (step.text !== undefined && typeof step.text !== "string")
      )
        fail("Choose exactly one selector: role/name, label, or exact text.");
      if (
        ["fill", "select"].includes(step.action) &&
        (typeof step.value !== "string" || step.value.length > 8000)
      )
        fail("Fill/select requires a bounded string value.");
      if (step.action === "check" && typeof step.value !== "boolean")
        fail("Check requires a boolean value.");
      return resolve(step);
    });
    if (!steps.some((s: any) => s.action === "visible"))
      fail("Every journey needs at least one visible UI assertion.");
    return {
      name: flow.name,
      actor: flow.actor,
      user: flow.actor === null ? null : actors[flow.actor],
      path: route(flow.path, fixtures),
      requests,
      steps,
    };
  });
  for (const table of usage) {
    if (table.actions.includes("select") && !reads.has(table.table))
      fail(`Include a nonempty read journey for ${table.table}.`);
    for (const action of table.actions)
      if (!commands.has(table.table + ":" + action))
        fail(`Include a successful UI ${action} request for ${table.table}.`);
  }
  if (!reads.size) fail("Include a nonempty read journey.");
  const memberWrites =
    writes.size > 0 || usage.some((t) => t.actions.some((a) => a !== "select"));
  if (memberWrites && [...usedActors].filter((a) => a !== null).length < 2)
    fail(
      "Member-write apps need journeys for at least two distinct signed-in actors.",
    );
  const result = {
    version: 1,
    projectId,
    origin,
    clock,
    records: [...fixtures.values()].map((f) => f.row),
    flows,
    proof: "isolated scripted client contract; real RLS is verified separately",
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 262144)
    fail("Expanded synthetic UI responses exceed 256 KiB.");
  return result;
}
export type DatabaseUiContract = ReturnType<typeof validateDatabaseUiContract>;
