import ts from "typescript";
import path from "node:path";
import { AppDatabaseError } from "./config.js";
import { compileQuery, type RuntimeQuery } from "./query.js";
import type { AppDatabaseSchema } from "../../../src/types/app-database.js";

const unknown = Symbol("dynamic expression");
const normalize = (p: string) =>
  p
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/app\//, "");
const client = "src/integrations/bump-database/client";
const queryKeys = new Set([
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
/** Inspect syntax, never execute generated code. Dynamic expressions remain unproved. */
export function inspectDatabaseQueries(
  files: { path: string; content: string }[],
  schema: AppDatabaseSchema,
) {
  if (
    files.length > 512 ||
    files.reduce((n, f) => n + Buffer.byteLength(f.content), 0) >
      4 * 1024 * 1024
  )
    throw new AppDatabaseError(
      "Database source inspection exceeds 512 files/4 MiB. Split or remove generated bulk source.",
    );
  const sources = new Map(
    files.map((f) => [
      normalize(f.path),
      ts.createSourceFile(
        normalize(f.path),
        f.content,
        ts.ScriptTarget.Latest,
        true,
      ),
    ]),
  );
  const host: ts.CompilerHost = {
    getSourceFile: (n) => sources.get(normalize(n)),
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (n) => sources.has(normalize(n)),
    readFile: (n) => sources.get(normalize(n))?.text,
    getCanonicalFileName: (n) => normalize(n),
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram(
      [...sources.keys()],
      { noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve },
      host,
    ),
    checker = program.getTypeChecker();
  let visited = 0,
    checked = 0,
    dynamic = 0,
    calls = 0;
  const usage = new Map<string, Set<string>>();
  const issues: string[] = [];
  const declaration = (node: ts.Node) =>
    checker.getSymbolAtLocation(node)?.declarations?.[0];
  const unwrap = (node: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
      ? unwrap(node.expression)
      : node;
  const initializer = (node: ts.Identifier) => {
    const d = declaration(node);
    return d &&
      ts.isVariableDeclaration(d) &&
      ts.isVariableDeclarationList(d.parent) &&
      d.parent.flags & ts.NodeFlags.Const
      ? d.initializer
      : undefined;
  };
  const expressionObject = (
    node: ts.Expression | undefined,
    depth = 0,
  ): ts.ObjectLiteralExpression | undefined => {
    if (!node || depth > 12) return;
    node = unwrap(node);
    if (ts.isObjectLiteralExpression(node)) return node;
    if (ts.isIdentifier(node))
      return expressionObject(initializer(node), depth + 1);
  };
  const literal = (node: ts.Expression | undefined, depth = 0): any => {
    if (!node || depth > 12) return unknown;
    node = unwrap(node);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))
      return ts.isNumericLiteral(node) ? Number(node.text) : node.text;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node)) return literal(initializer(node), depth + 1);
    if (
      ts.isPrefixUnaryExpression(node) &&
      [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(
        node.operator,
      )
    ) {
      const n = literal(node.operand, depth + 1);
      return typeof n === "number"
        ? node.operator === ts.SyntaxKind.MinusToken
          ? -n
          : n
        : unknown;
    }
    if (ts.isArrayLiteralExpression(node)) {
      const a = node.elements.map((n) =>
        ts.isSpreadElement(n)
          ? unknown
          : literal(n as ts.Expression, depth + 1),
      );
      return a.includes(unknown) ? unknown : a;
    }
    const object = expressionObject(node, depth);
    if (!object) return unknown;
    const value: Record<string, unknown> = {};
    for (const property of object.properties) {
      if (
        !ts.isPropertyAssignment(property) &&
        !ts.isShorthandPropertyAssignment(property)
      )
        return unknown;
      const key =
        property.name &&
        (ts.isIdentifier(property.name) ||
          ts.isStringLiteralLike(property.name))
          ? property.name.text
          : undefined;
      if (key === undefined) return unknown;
      const next = literal(
        ts.isShorthandPropertyAssignment(property)
          ? property.name
          : property.initializer,
        depth + 1,
      );
      if (next === unknown) return unknown;
      Object.defineProperty(value, key, {
        value: next,
        enumerable: true,
        configurable: true,
      });
    }
    return value;
  };
  const partial = (node: ts.Expression | undefined) => {
    const object = expressionObject(node),
      result: Record<string, any> = {};
    if (!object) return result;
    for (const p of object.properties) {
      if (ts.isSpreadAssignment(p)) {
        for (const key of Object.keys(result)) delete result[key];
        continue;
      }
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p))
        continue;
      const key =
        ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)
          ? p.name.text
          : undefined;
      if (key !== undefined)
        Object.defineProperty(result, key, {
          value: literal(
            ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer,
          ),
          enumerable: true,
          configurable: true,
        });
    }
    return result;
  };
  const imported = (node: ts.Node, depth = 0): string | undefined => {
    if (depth > 12) return;
    if (ts.isPropertyAccessExpression(node)) {
      const root = imported(node.expression, depth + 1);
      if (root === "namespace" && node.name.text === "database")
        return "database";
      if (root === "namespace" && node.name.text === "query") return "query";
      if (root === "database") return node.name.text;
      return;
    }
    if (!ts.isIdentifier(node)) return;
    const d = declaration(node);
    if (d && ts.isImportSpecifier(d)) {
      const module = d.parent.parent.parent.moduleSpecifier;
      if (
        !ts.isStringLiteralLike(module) ||
        !isClient(module.text, node.getSourceFile().fileName)
      )
        return;
      const name = (d.propertyName || d.name).text;
      return ["database", "query"].includes(name) ? name : undefined;
    }
    if (d && ts.isNamespaceImport(d)) {
      const module = d.parent.parent.moduleSpecifier;
      return ts.isStringLiteralLike(module) &&
        isClient(module.text, node.getSourceFile().fileName)
        ? "namespace"
        : undefined;
    }
    const value = initializer(node);
    if (value) return imported(value, depth + 1);
    if (
      d &&
      ts.isBindingElement(d) &&
      ts.isObjectBindingPattern(d.parent) &&
      ts.isVariableDeclaration(d.parent.parent) &&
      d.parent.parent.initializer &&
      imported(d.parent.parent.initializer, depth + 1) === "database"
    )
      return (d.propertyName || d.name).getText();
  };
  const isClient = (module: string, file: string) => {
    const p = module.startsWith("@/")
      ? "src/" + module.slice(2)
      : normalize(path.posix.join(path.posix.dirname(file), module));
    return p.replace(/\.[cm]?[jt]sx?$/, "") === client;
  };
  const check = (node: ts.CallExpression, method: string) => {
    calls++;
    const args = node.arguments,
      table = literal(args[0]),
      options = partial(args[1]);
    const track = (t: unknown, action: unknown) => {
      if (typeof t === "string" && typeof action === "string") {
        if (!usage.has(t)) usage.set(t, new Set());
        usage.get(t)!.add(action);
      }
    };
    if (["select", "insert", "update", "remove"].includes(method))
      track(table, method === "remove" ? "delete" : method);
    if (method === "select") {
      for (const key of Object.keys(options))
        if (!queryKeys.has(key)) throw Error(`Unknown select option ${key}.`);
      for (const [key, max, min] of [
        ["limit", 100, 1],
        ["offset", 10000, 0],
      ] as const)
        if (
          key in options &&
          options[key] !== unknown &&
          (!Number.isInteger(options[key]) ||
            options[key] < min ||
            options[key] > max)
        )
          throw Error(
            `${key} must be ${min}–${max}. Use filtered aggregates and pagination; never total a capped client page.`,
          );
    }
    let query: any;
    if (method === "select" && typeof table === "string") {
      const full = literal(args[1]);
      query = {
        table,
        action: "select",
        ...Object.fromEntries(
          Object.entries(
            full !== unknown && full !== undefined ? full : options,
          ).filter(([, v]) => v !== unknown),
        ),
      };
      if (args[1] && full === unknown) dynamic++;
    } else if (method === "query") {
      query = literal(args[0]);
      const known = partial(args[0]);
      if (
        known.limit !== undefined &&
        known.limit !== unknown &&
        (!Number.isInteger(known.limit) || known.limit < 1 || known.limit > 100)
      )
        throw Error(
          "limit must be 1–100. Use filtered aggregates and pagination.",
        );
      if (
        query === unknown &&
        known.action === "select" &&
        typeof known.table === "string"
      ) {
        query = Object.fromEntries(
          Object.entries(known).filter(([, v]) => v !== unknown),
        );
        dynamic++;
      }
    } else if (
      ["insert", "update", "remove"].includes(method) &&
      typeof table === "string"
    ) {
      const body = method === "insert" ? args[1] : args[2],
        values = partial(body),
        actual = schema.tables.find((t) => t.name === table);
      if (!actual) throw Error(`Unknown table ${table}.`);
      if (method !== "remove")
        for (const key of Object.keys(values)) {
          const column = actual.columns.find((c) => c.name === key),
            command = method as "insert" | "update";
          if (!column) throw Error(`Unknown column ${table}.${key}.`);
          if (
            ["id", "user_id", "created_at"].includes(key) ||
            column.onUpdate ||
            (actual.writable && !actual.writable[command].includes(key))
          )
            throw Error(`${table}.${key} is not writable.`);
        }
      const full = literal(body);
      if (method !== "remove" && full === unknown) {
        dynamic++;
        return;
      }
      query = {
        table,
        action: method === "remove" ? "delete" : method,
        ...(method !== "remove" ? { values: full } : {}),
        ...(method !== "insert"
          ? {
              filters: {
                id:
                  literal(args[1]) === unknown
                    ? "00000000-0000-4000-8000-000000000000"
                    : literal(args[1]),
              },
            }
          : {}),
      };
    } else if (method === "transaction") {
      const steps = literal(args[0]);
      if (steps === unknown) {
        dynamic++;
        return;
      }
      if (!Array.isArray(steps) || !steps.length || steps.length > 8)
        throw Error("Transactions require 1–8 steps.");
      steps.forEach((step: any, index: number) => {
        track(step.table, step.action);
        if (
          step.action !== "select" &&
          ![0, 1].includes(step.expectedAffectedRows)
        )
          throw Error(
            "Each transaction write requires expectedAffectedRows:0|1.",
          );
        const resolved = JSON.parse(JSON.stringify(step), (_k, v) => {
          if (v && typeof v === "object" && !Array.isArray(v) && "step" in v) {
            if (
              Object.keys(v).some((k) => !["step", "field"].includes(k)) ||
              v.field !== "id" ||
              !Number.isInteger(v.step) ||
              v.step < 0 ||
              v.step >= index
            )
              throw Error(
                "Transaction references must use an earlier step and field:id.",
              );
            return "00000000-0000-4000-8000-000000000000";
          }
          return v;
        });
        compileQuery(resolved, schema);
        checked++;
      });
      return;
    } else {
      dynamic++;
      return;
    }
    if (query === unknown) {
      dynamic++;
      return;
    }
    track(query.table, query.action);
    compileQuery(query as RuntimeQuery, schema);
    checked++;
  };
  for (const source of sources.values()) {
    const walk = (node: ts.Node) => {
      if (++visited > 200000)
        throw new AppDatabaseError(
          "Database source inspection node budget exceeded.",
        );
      if (ts.isCallExpression(node)) {
        const method = imported(node.expression);
        if (
          method &&
          [
            "select",
            "query",
            "insert",
            "update",
            "remove",
            "transaction",
          ].includes(method)
        )
          try {
            check(node, method);
          } catch (error) {
            const position = source.getLineAndCharacterOfPosition(
              node.getStart(source),
            );
            issues.push(
              `${source.fileName}:${position.line + 1}: ${method}: ${(error as Error).message}`,
            );
          }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  }
  if (issues.length)
    throw new AppDatabaseError(
      `Generated database query contract failed:\n${issues.slice(0, 16).join("\n")}\nInspect get_app_database_capabilities(topic:queries/transactions), fix the source and rebuild.`,
      "APP_DATABASE_SOURCE_QUERY_INVALID",
      409,
    );
  return {
    checked,
    dynamic,
    uiRequired: calls > 0,
    usage: [...usage].map(([table, actions]) => ({
      table,
      actions: [...actions],
    })),
    proof: "known syntax only; dynamic requests require isolated UI journeys",
  };
}
