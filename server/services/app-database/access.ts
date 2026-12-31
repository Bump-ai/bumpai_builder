import { createHash } from "node:crypto";
import type {
  AppDatabaseTableInput,
  AppDatabaseAccessExpectation,
  AppDatabaseSchema,
  AppDatabaseAccessContext,
} from "../../../src/types/app-database.js";
import {
  AppDatabaseError,
  quoteIdentifier as q,
  projectNames,
} from "./config.js";
import { defaultCommands } from "./definitionExtras.js";
import { signDatabaseReview, verifyDatabaseReview } from "./reviews.js";
import { dependencyOrder } from "./relationships.js";
import { compileRule, validatePolicyGraph } from "./policies.js";
import { columnOptions } from "./column-rules.js";
import { parse } from "pgsql-ast-parser";
import { MAX_MANAGED_TABLES } from "./limits.js";

export const databaseAccessInstructions = [
  "Declare context.audiences for each changed table: owner, related people, members or public, with a product reason. Related-person reads need owner/lookup rules, not blanket member_read. Protect lifecycle writes explicitly. Detailed expectations/stateChecks are optional Deep Security Scan inputs, not initial-build requirements.",
  "Infer access from the requested workflows. Login does not imply private-only reads. Plan with the inspected revision, complete typed tables, purpose and audiences; then apply the returned short planId alone. Never invent another copy of the definitions when applying.",
  "Presets: private for personal rows; member_read for signed-in community reads; public_read for deliberately public content. Preset writes are owner-only. For teams/roles/record shares/publication rules fetch get_app_database_capabilities(topic:policies) and use structured rules plus writable column protection. permissions remains an upper bound. Advanced rules override preset predicates; never interpret the compatibility access label as the effective policy.",
  "Examples: personal notes—A reads/changes A’s notes, B cannot; signed-in forum—A/B read posts and add their own replies, B cannot change A’s post and anonymous readers are denied; public feed—anyone reads, only signed-in authors change their own posts. For replies use references.scope=shared to a readable member_read/public_read parent; same_owner relationships deliberately require the same author and cannot model a community reply.",
  "Never turn a requested shared workflow into private records just to pass a migration. Report unsupported access requirements. Never disable RLS, expose private data as a workaround, invent admin roles, or bypass the maintained client. Existing-data access changes need the creator’s deliberate intended audience.",
  "After migration wire the real app and build. Normal verification checks integration and actual catalog/RLS integrity. Extensive rollback-only permission cases and full synthetic browser journeys run only when explicitly requested or through Deep Security Scan. Missing deep-test evidence is not a build failure; never claim unperformed checks passed.",
];
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export const accessDefinitionHash = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");
export const referenceScope = (
  ref: NonNullable<AppDatabaseTableInput["columns"][number]["references"]>,
) => ref.scope || "same_owner";
export function inheritAccessDefaults(
  tables: AppDatabaseTableInput[],
  before: AppDatabaseSchema["tables"],
) {
  for (const table of tables) {
    const prior = before.find((t) => t.name === table.name);
    if (table.permissions === undefined)
      table.permissions = [
        ...(prior?.permissions ??
          (table.viewOf ? ["select" as const] : defaultCommands)),
      ];
    if (table.allowGuests === undefined && !table.viewOf)
      table.allowGuests = Boolean(prior?.allowGuests);
    if (!prior) continue;
    if (table.indexes === undefined && prior.indexes?.length)
      table.indexes = structuredClone(prior.indexes);
    if (table.rules === undefined && prior.rules)
      table.rules = structuredClone(prior.rules);
    if (table.writable === undefined && prior.writable)
      table.writable = structuredClone(prior.writable);
    for (const column of table.columns) {
      const previousColumn = prior.columns.find((c) => c.name === column.name);
      for (const key of columnOptions)
        if (column[key] === undefined && previousColumn?.[key] !== undefined)
          (column as any)[key] = structuredClone(previousColumn[key]);
      const old = prior.columns.find((c) => c.name === column.name)?.references;
      if (old) {
        if (!column.references) column.references = { ...old };
        else if (column.references.scope === undefined && old.scope)
          column.references.scope = old.scope;
      }
    }
  }
  return tables;
}

export function policyExpressions(
  definition: AppDatabaseTableInput,
  tables: AppDatabaseTableInput[] = [],
) {
  const kind = `current_setting('bump.user_kind',true)${definition.allowGuests ? "=ANY(ARRAY['member'::text,'guest'::text])" : "='member'"}`;
  const member = `(auth.uid() IS NOT NULL AND ${kind} AND auth.backend_ready())`;
  const owns = `(auth.uid()=user_id AND ${kind} AND auth.backend_ready())`;
  const parents = definition.columns
    .filter((c) => c.references && referenceScope(c.references) === "shared")
    .map((column, i) => {
      const alias = q(`bump_parent_${i}`);
      const exists = `EXISTS(SELECT 1 FROM app.${q(column.references!.table)} ${alias} WHERE ${alias}.id=${q(definition.name)}.${q(column.name)})`;
      return column.nullable
        ? `(${q(column.name)} IS NULL OR ${exists})`
        : exists;
    });
  const guard = (value: string) =>
    parents.length ? `(${value} AND ${parents.join(" AND ")})` : value;
  return {
    insert: guard(
      definition.rules
        ? `(auth.backend_ready() AND ${compileRule(definition.rules.insert, definition, tables)})`
        : owns,
    ),
    updateUsing: guard(
      definition.rules
        ? `(auth.backend_ready() AND ${compileRule(definition.rules.update?.using, definition, tables)})`
        : owns,
    ),
    updateCheck: guard(
      definition.rules
        ? `(auth.backend_ready() AND ${compileRule(definition.rules.update?.check, definition, tables)})`
        : owns,
    ),
    delete: guard(
      definition.rules
        ? `(auth.backend_ready() AND ${compileRule(definition.rules.delete, definition, tables)})`
        : owns,
    ),
    read: guard(
      definition.rules
        ? `(auth.backend_ready() AND ${compileRule(definition.rules.select, definition, tables)})`
        : definition.access === "public_read"
          ? "auth.backend_ready()"
          : definition.access === "member_read"
            ? member
            : owns,
    ),
    owns: guard(owns),
  };
}
// pg_get_expr omits app qualification under the service's fixed app,pg_catalog search path.
export function normalizePolicy(value: string | null) {
  if (!value) return "";
  const walk = (node: any): any => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    if (["integer", "numeric"].includes(node.type))
      return { type: "number", value: node.value };
    if (
      node.type === "unary" &&
      node.op === "-" &&
      ["integer", "numeric"].includes(node.operand?.type)
    )
      return { type: "number", value: -node.operand.value };
    if (
      node.type === "cast" &&
      node.to?.name === "text" &&
      node.operand?.type === "string"
    )
      return walk(node.operand);
    if (
      node.type === "cast" &&
      ["integer", "numeric", "double precision", "int4", "float8"].includes(
        node.to?.name,
      )
    ) {
      const operand = walk(node.operand);
      if (
        operand?.type === "number" &&
        (!["integer", "int4"].includes(node.to.name) ||
          Number.isInteger(operand.value))
      )
        return operand;
      if (
        operand?.type === "string" &&
        /^-?\d+(\.\d+)?$/.test(operand.value) &&
        Number.isFinite(Number(operand.value)) &&
        (!["integer", "int4"].includes(node.to.name) ||
          Number.isInteger(Number(operand.value)))
      )
        return { type: "number", value: Number(operand.value) };
    }
    if (
      node.type === "cast" &&
      node.operand?.type === "string" &&
      node.to?.name === "uuid"
    )
      return { type: "uuid", value: node.operand.value.toLowerCase() };
    if (
      node.type === "cast" &&
      node.operand?.type === "string" &&
      ["timestamptz", "timestamp with time zone"].includes(node.to?.name)
    )
      return {
        type: "timestamptz",
        value: new Date(node.operand.value).toISOString(),
      };
    if (node.type === "table" && node.name?.schema === "app") {
      const copy = structuredClone(node);
      delete copy.name.schema;
      return Object.fromEntries(
        Object.entries(copy).map(([k, v]) => [k, walk(v)]),
      );
    }
    if (node.type === "binary" && ["AND", "OR"].includes(node.op)) {
      const children: any[] = [];
      const flatten = (n: any): void => {
        if (n?.type === "binary" && n.op === node.op) {
          flatten(n.left);
          flatten(n.right);
        } else children.push(walk(n));
      };
      flatten(node.left);
      flatten(node.right);
      return { type: "boolean_group", op: node.op, children };
    }
    return Object.fromEntries(
      Object.entries(node).map(([k, v]) => [k, walk(v)]),
    );
  };
  try {
    return canonical(walk(parse(`SELECT ${value}`)));
  } catch {
    return `unparsed:${value}`;
  } // Unsupported catalog expressions fail closed.
}

export function validateAccessRelationships(all: AppDatabaseTableInput[]) {
  validatePolicyGraph(all);
  const rank = { private: 0, member_read: 1, public_read: 2 };
  for (const table of all)
    for (const column of table.columns)
      if (column.references) {
        const ref = column.references,
          target = all.find((t) => t.name === ref.table);
        if (!target || target.viewOf)
          throw new AppDatabaseError(
            "Relationships must target an existing base table.",
          );
        if (referenceScope(ref) === "same_owner") {
          if (table.access !== "private")
            throw new AppDatabaseError(
              "Same-owner relationships require private rows. For shared community replies, plan references.scope=shared with a readable shared parent; never silently privatize the requested workflow.",
            );
        } else if (referenceScope(ref) === "reference") {
          if (!table.rules)
            throw new AppDatabaseError(
              "Reference-only foreign keys require explicit advanced policies and fixture tests; they supply integrity without an implicit parent-read grant.",
            );
        } else if (
          (!target.rules && target.access === "private") ||
          (!table.rules &&
            !target.rules &&
            rank[table.access] > rank[target.access]) ||
          !(target.permissions ?? defaultCommands).includes("select") ||
          (table.allowGuests &&
            target.access !== "public_read" &&
            !target.allowGuests)
        ) {
          throw new AppDatabaseError(
            "A shared relationship requires a readable member_read/public_read parent with an audience at least as broad as the child, including explicit guest access.",
          );
        }
      }
}
export function expectedAccess(
  table: Pick<
    AppDatabaseTableInput,
    "access" | "permissions" | "allowGuests" | "viewOf" | "rules"
  >,
  actor: AppDatabaseAccessExpectation["actor"],
  action: AppDatabaseAccessExpectation["action"],
) {
  if (table.rules) return undefined; // Membership/row-dependent intent needs observed fixture tests.
  if (
    !(table.permissions ?? defaultCommands).includes(action) ||
    (table.viewOf && action !== "select")
  )
    return false;
  if (action === "select" && table.access === "public_read") return true;
  if (actor === "anonymous") return false;
  if (actor.startsWith("guest") && !table.allowGuests) return false;
  return action === "select" && table.access === "member_read"
    ? true
    : actor === "owner" || actor === "guest_owner";
}
export function validateAccessExpectations(
  tables: Array<
    Pick<
      AppDatabaseTableInput,
      "name" | "access" | "permissions" | "allowGuests" | "viewOf" | "rules"
    >
  >,
  input: unknown,
  requireCoverage = true,
): AppDatabaseAccessExpectation[] {
  if (
    !Array.isArray(input) ||
    input.length > (requireCoverage ? 48 : MAX_MANAGED_TABLES * 8) ||
    !input.length
  )
    throw new AppDatabaseError(
      "Provide bounded concrete access expectations (up to 48 per plan).",
    );
  const seen = new Set<string>(),
    covered = new Set<string>();
  const result = input.map((item: any) => {
    if (
      !item ||
      typeof item !== "object" ||
      Object.keys(item).some(
        (k) => !["table", "actor", "action", "allowed", "scenario"].includes(k),
      ) ||
      ![
        "owner",
        "other_member",
        "anonymous",
        "guest_owner",
        "guest_other",
      ].includes(item.actor) ||
      !defaultCommands.includes(item.action) ||
      typeof item.allowed !== "boolean"
    )
      throw new AppDatabaseError(
        "Each expectation needs table, actor (app row owner/other_member/anonymous/guest_owner/guest_other), action and allowed boolean.",
      );
    if (
      item.scenario !== undefined &&
      (typeof item.scenario !== "string" ||
        !item.scenario.trim() ||
        item.scenario.length > 160)
    )
      throw new AppDatabaseError(
        "Access scenarios must describe role/membership/row state in 1–160 characters.",
      );
    if (
      requireCoverage &&
      item.action === "insert" &&
      ["other_member", "guest_other"].includes(item.actor)
    )
      throw new AppDatabaseError(
        `INSERT expectation for ${item.table}: the signed-in caller owns its NEW row. Use actor:'owner' (or guest_owner), not ${item.actor}; describe different memberships/roles as separate scenarios. other_member/guest_other apply to existing rows.`,
      );
    const table = tables.find((t) => t.name === item.table),
      baseKey = `${item.table}:${item.actor}:${item.action}`,
      key = `${baseKey}:${item.scenario?.trim() || ""}`;
    if (!table || seen.has(key))
      throw new AppDatabaseError(
        `Expectations must name distinct scenarios on proposed tables. Invalid/duplicate: ${JSON.stringify({ table: item.table, actor: item.actor, action: item.action, scenario: item.scenario })}.`,
      );
    seen.add(key);
    covered.add(baseKey);
    if (table.rules && requireCoverage && !item.scenario)
      throw new AppDatabaseError(
        "Advanced rules require an explicit scenario for each expectation: membership/role, tenant and relevant row state. Use separate scenarios for collaborators and outsiders.",
      );
    const preset = expectedAccess(table, item.actor, item.action);
    if (preset !== undefined && preset !== item.allowed)
      throw new AppDatabaseError(
        `Access intent conflicts with ${item.table}: ${item.actor} ${item.action} should be ${item.allowed ? "allowed" : "denied"}. Fetch get_app_database_capabilities(topic:policies) for conditional published/private rules; changing the access preset alone cannot represent mixed row states.`,
        "APP_DATABASE_ACCESS_INTENT_MISMATCH",
      );
    return {
      table: item.table,
      actor: item.actor,
      action: item.action,
      allowed: item.allowed,
      ...(item.scenario ? { scenario: item.scenario.trim() } : {}),
    } as AppDatabaseAccessExpectation;
  });
  if (requireCoverage)
    for (const table of tables)
      for (const [actor, action] of [
        ["owner", "select"],
        ["other_member", "select"],
        ["anonymous", "select"],
        ...(!table.viewOf ? [["other_member", "update"]] : []),
      ]) {
        if (!covered.has(`${table.name}:${actor}:${action}`))
          throw new AppDatabaseError(
            `Include ${actor} ${action} for ${table.name}. Explicitly test intended sharing as well as denials.`,
          );
      }
  return result;
}
export interface AccessReview {
  mode?: "basic" | "deep";
  actor: string;
  database: string;
  hash: string;
  expectedRevision: number;
  purpose: string;
  expectations: AppDatabaseAccessExpectation[];
  context?: AppDatabaseAccessContext;
  backendEpoch?: number;
}
export function validateAccessContext(
  tables: AppDatabaseTableInput[],
  expectations: AppDatabaseAccessExpectation[],
  input: unknown,
  detailed = true,
): AppDatabaseAccessContext {
  const c = (!detailed && input && typeof input === "object"
    ? { ...input, stateChecks: (input as AppDatabaseAccessContext).stateChecks ?? [] }
    : input) as AppDatabaseAccessContext;
  if (
    !c ||
    typeof c !== "object" ||
    Object.keys(c).some((k) => !["audiences", "stateChecks"].includes(k)) ||
    !Array.isArray(c.audiences) ||
    c.audiences.length !== tables.length ||
    !Array.isArray(c.stateChecks) ||
    c.stateChecks.length > 16
  )
    throw new AppDatabaseError(
      "Plan context needs one audience/reason per changed table and stateChecks (explicit [] when no lifecycle changes access). Inspect the product workflow, not only a login requirement.",
    );
  const seen = new Set<string>();
  for (const a of c.audiences) {
    if (
      !a ||
      Object.keys(a).some(
        (k) => !["table", "audience", "reason"].includes(k),
      ) ||
      seen.has(a.table) ||
      !tables.some((t) => t.name === a.table) ||
      !["owner", "related", "members", "public"].includes(a.audience) ||
      typeof a.reason !== "string" ||
      a.reason.trim().length < 10 ||
      a.reason.length > 300
    )
      throw new AppDatabaseError(
        "Each audience needs a distinct changed table, owner/related/members/public and a 10–300 character product reason.",
      );
    seen.add(a.table);
    const table = tables.find((t) => t.name === a.table)!;
    if (!detailed && !table.rules && !table.viewOf && ((a.audience === "owner" && table.access !== "private") || (a.audience === "members" && table.access !== "member_read") || (a.audience === "public" && table.access !== "public_read")))
      throw new AppDatabaseError(`${a.table}: declared audience conflicts with its access preset. Use typed rules for conditional/lifecycle visibility; do not silently change privacy or sharing intent.`);
    const reads = expectations.filter(
      (e) => e.table === a.table && e.action === "select",
    );
    if (a.audience === "related" && !table.rules)
      throw new AppDatabaseError(
        `${a.table}: related-person visibility requires advanced lookup/ownership rules, not blanket member_read/public_read. Fetch the policies capability.`,
      );
    if (
      a.audience === "owner" &&
      reads.some(
        (e) =>
          e.allowed &&
          ["other_member", "guest_other", "anonymous"].includes(e.actor),
      )
    )
      throw new AppDatabaseError(
        `${a.table}: owner-only audience conflicts with shared read expectations.`,
      );
    if (
      ["related", "members"].includes(a.audience) &&
      reads.some((e) => e.actor === "anonymous" && e.allowed)
    )
      throw new AppDatabaseError(
        `${a.table}: anonymous reads conflict with the declared audience.`,
      );
    if (
      detailed && a.audience === "public" &&
      !reads.some((e) => e.actor === "anonymous" && e.allowed)
    )
      throw new AppDatabaseError(
        `${a.table}: a public audience needs an allowed anonymous read expectation.`,
      );
  }
  const keys = new Set<string>();
  if (!detailed && c.stateChecks.length)
    throw new AppDatabaseError("Detailed stateChecks require explicit expectations. Omit both for a basic plan; keep lifecycle behavior in typed rules.");
  for (const s of c.stateChecks) {
    if (
      !s ||
      Object.keys(s).some(
        (k) =>
          ![
            "table",
            "action",
            "actor",
            "allowedScenario",
            "deniedScenario",
          ].includes(k),
      ) ||
      !seen.has(s.table) ||
      !defaultCommands.includes(s.action) ||
      typeof s.allowedScenario !== "string" ||
      typeof s.deniedScenario !== "string" ||
      s.allowedScenario === s.deniedScenario
    )
      throw new AppDatabaseError(
        "State checks need a changed table, action/actor and distinct allowed/denied scenario names.",
      );
    for (const [allowed, scenario] of [
      [true, s.allowedScenario],
      [false, s.deniedScenario],
    ] as const)
      if (
        !expectations.some(
          (e) =>
            e.table === s.table &&
            e.action === s.action &&
            e.actor === s.actor &&
            e.allowed === allowed &&
            e.scenario === scenario,
        )
      )
        throw new AppDatabaseError(
          `${s.table}: state check must match an explicit ${allowed ? "allowed" : "denied"} expectation for ${s.actor} ${s.action}, scenario ${JSON.stringify(scenario)}.`,
        );
    const key = canonical(s);
    if (keys.has(key))
      throw new AppDatabaseError("State checks must be distinct.");
    keys.add(key);
  }
  return structuredClone(c);
}
export function planDatabaseAccess(
  projectId: string,
  actor: string,
  tables: AppDatabaseTableInput[],
  schema: AppDatabaseSchema,
  input: {
    expectedRevision: number;
    purpose: string;
    expectations?: unknown;
    context?: unknown;
  },
  backendEpoch?: number,
) {
  if (
    input.expectedRevision !== schema.revision ||
    !schema.tables.every((t) => t.verified)
  )
    throw new AppDatabaseError(
      "Inspect the current verified schema revision before planning access.",
      "APP_DATABASE_REVISION_CHANGED",
      409,
    );
  if (
    typeof input.purpose !== "string" ||
    input.purpose.trim().length < 10 ||
    input.purpose.length > 600
  )
    throw new AppDatabaseError(
      "Describe the requested app workflow and sharing purpose in 10–600 characters.",
    );
  inheritAccessDefaults(tables, schema.tables);
  const proposed = [
    ...schema.tables.filter(
      (t) => !tables.some((next) => next.name === t.name),
    ),
    ...tables,
  ] as AppDatabaseTableInput[];
  dependencyOrder(proposed);
  validateAccessRelationships(proposed);
  const detailed = input.expectations !== undefined;
  const expectations = detailed ? validateAccessExpectations(tables, input.expectations) : tables.flatMap(table=>table.rules?[]:([
    ["owner","select"],["other_member","select"],["anonymous","select"],...(!table.viewOf?[["other_member","update"]]:[])
  ] as [AppDatabaseAccessExpectation["actor"],AppDatabaseAccessExpectation["action"]][]).map(([actor,action])=>({table:table.name,actor,action,allowed:expectedAccess(table,actor,action)!})));
  const context =
    input.context === undefined
      ? undefined
      : validateAccessContext(tables, expectations, input.context, detailed);
  const details: AccessReview = {
    mode: detailed ? "deep" : "basic",
    actor,
    database: projectNames(projectId).database,
    hash: accessDefinitionHash(tables),
    expectedRevision: schema.revision,
    purpose: input.purpose.trim(),
    expectations,
    ...(context ? { context } : {}),
    ...(backendEpoch !== undefined ? { backendEpoch } : {}),
  };
  return {
    planId: signDatabaseReview(projectId, actor, "access-plan", details),
    expiresInSeconds: 300,
    purpose: details.purpose,
    tables,
    expectations,
    ...(context ? { context } : {}),
    instructions: databaseAccessInstructions,
    audienceReview: tables.map((table) => ({
      table: table.name,
      declaredAudience:
        context?.audiences.find((a) => a.table === table.name)?.audience ??
        "legacy unspecified",
      effectiveRead: table.rules
        ? "Conditional predicates; verify actual related/outsider/state fixtures."
        : table.access === "public_read"
          ? "Every visitor can read every row, including lifecycle states."
          : table.access === "member_read"
            ? "Every signed-in member can read every row, including unrelated nonparticipants."
            : "Only the native row author can read.",
      review:
        "Check this audience against the creator\u2019s actual workflow before applying. UI filters never narrow server authority.",
    })),
  };
}
export function verifyAccessPlan(
  token: unknown,
  projectId: string,
  actor: string,
  tables: AppDatabaseTableInput[],
  revision: number,
  backendEpoch?: number,
): AccessReview {
  const plan = verifyDatabaseReview(
    token,
    projectId,
    actor,
    "access-plan",
  ) as AccessReview;
  if (
    plan.database !== projectNames(projectId).database ||
    plan.expectedRevision !== revision ||
    plan.hash !== accessDefinitionHash(tables) ||
    plan.backendEpoch !== backendEpoch
  )
    throw new AppDatabaseError(
      "Access plan does not match these exact definitions/database/revision/backend epoch. Plan the intended access again.",
      "APP_DATABASE_ACCESS_PLAN_CHANGED",
      409,
    );
  if (plan.mode !== "basic") validateAccessExpectations(tables, plan.expectations);
  if (plan.context)
    validateAccessContext(tables, plan.expectations, plan.context, plan.mode !== "basic");
  return plan;
}
