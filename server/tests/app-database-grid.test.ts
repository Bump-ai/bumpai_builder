import assert from "node:assert/strict";
import test from "node:test";
import { gridPlan, csvCell } from "../services/app-database/grid.js";
import { validateAppSql } from "../services/app-database/sql.js";
const table: any = {
  name: "records",
  columns: [
    { name: "id", type: "uuid" },
    { name: "created_at", type: "timestamp with time zone" },
    { name: "user_id", type: "text" },
    { name: "title", type: "text" },
    { name: "amount", type: "numeric" },
    { name: "enabled", type: "boolean" },
    { name: "metadata", type: "jsonb" },
  ],
};
test("management filters remain parameterized and type checked with stable pagination", () => {
  const plan = gridPlan(table, {
    page: 3,
    perPage: 25,
    orderBy: "amount",
    descending: false,
    filters: [
      { column: "title", operator: "contains", value: "' OR true --_%" },
      { column: "amount", operator: "gte", value: "12.50" },
      { column: "enabled", operator: "eq", value: "false" },
      { column: "metadata", operator: "eq", value: { tags: ["a"] } },
      { column: "user_id", operator: "not_null" },
    ],
  });
  assert.equal(plan.page, 3);
  assert.equal(plan.perPage, 25);
  assert.match(plan.order, /amount.*ASC,id/);
  assert.equal(plan.parameters[2], false);
  assert.deepEqual(JSON.parse(String(plan.parameters[3])), { tags: ["a"] });
  assert.equal(plan.where.includes("OR true"), false);
  assert.equal(String(plan.parameters[0]).includes("\\_\\%"), true);
  for (const input of [
    { orderBy: "pg_catalog.secret" },
    { filters: [{ column: "unknown", operator: "eq", value: "a" }] },
    { perPage: 20 },
    { page: 1000, perPage: 100 },
    { filters: [{ column: "enabled", operator: "gt", value: true }] },
    { filters: [{ column: "amount", operator: "eq", value: "NaN" }] },
    { filters: [{ column: "metadata", operator: "contains", value: "a" }] },
    { columns: ["title", "title"] },
    { filters: [{ column: "title", operator: "eq", value: null }] },
  ])
    assert.throws(() => gridPlan(table, input as any));
});
test("CSV quoting preserves records and prevents spreadsheet formula execution", () => {
  for (const value of [
    "=HYPERLINK(1)",
    "@SUM(1)",
    "+formula",
    "-formula",
    "\tformula",
  ])
    assert.equal(csvCell(value).slice(1, 2), "'");
  assert.equal(csvCell(-12).slice(1, -1), "-12");
  assert.equal(csvCell("line1\nline2").slice(1, -1), "line1\nline2");
  assert.equal(csvCell(null).length, 2);
  assert.equal(
    JSON.parse(
      csvCell({ tags: ["a"] })
        .slice(1, -1)
        .replaceAll(String.fromCharCode(34, 34), String.fromCharCode(34)),
    ).tags[0],
    "a",
  );
});
test("constant SQL reads use the same AST restrictions as table reads", () => {
  assert.deepEqual(validateAppSql("SELECT 1 AS ready", "read").tables, []);
  for (const sql of [
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT pg_sleep(1)",
    "SELECT set_config('role','postgres',true)",
    "SELECT * FROM auth.users",
    "SELECT 1; DELETE FROM app.records",
  ])
    assert.throws(() => validateAppSql(sql, "read"));
});
