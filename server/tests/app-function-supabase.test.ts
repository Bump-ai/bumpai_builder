import test from "node:test";
import assert from "node:assert/strict";
import { supabaseFunctionEpoch, supabaseFunctionRequest, querySupabaseFunction } from "../services/supabase/SupabaseFunctionData.js";
import { openSupabaseFunctionToken, sealSupabaseFunctionToken } from "../services/app-functions/supabase-session.js";
import type { InvocationContext } from "../services/app-functions/data-broker.js";
import type { SupabaseDataSchema } from "../../src/types/supabase-data.js";

const schema: SupabaseDataSchema = {
  tables: [{
    name: "notes", physicalName: "bump_project_notes", accessMode: "private", schema: "public", policyStatus: "verified",
    columns: [
      { name: "id", type: "uuid", nullable: false, primaryKey: true, generated: true, hasDefault: true },
      { name: "user_id", type: "uuid", nullable: false, primaryKey: false, generated: false, hasDefault: true },
      { name: "content", type: "text", nullable: false, primaryKey: false, generated: false, hasDefault: false },
    ],
  }],
};

test("Supabase workload queries cannot switch tables, override member ownership or make unbounded writes", () => {
  const rowId = "5197cc57-7f64-48e6-b47a-2e9e266a406f";
  assert.throws(() => supabaseFunctionRequest(schema, { table: "bump_other_notes", action: "select" }, true));
  assert.throws(() => supabaseFunctionRequest(schema, { table: "notes", action: "update", filters: { content: "any" }, values: { content: "new" } }, true));
  assert.throws(() => supabaseFunctionRequest(schema, { table: "notes", action: "insert", values: { content: "new", user_id: rowId } }, false));
  assert.throws(() => supabaseFunctionRequest(schema, { table: "notes", action: "insert", values: { content: "new" } }, true));
  const update = supabaseFunctionRequest(schema, { table: "notes", action: "update", filters: { id: rowId }, values: { content: "new" } }, true);
  assert.equal(update.method, "PATCH");
  assert.equal(update.path, `/rest/v1/bump_project_notes?id=eq.${rowId}`);
  assert.throws(() => supabaseFunctionRequest({ tables: [{ ...schema.tables[0], policyStatus: "changed" }] },
    { table: "notes", action: "select" }, true));
});

test("member data calls forward the visitor token to PostgREST so its RLS applies", async t => {
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.equal(new URL(url).hostname, "fixture.supabase.co");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("apikey"), "public-fixture");
    assert.equal(headers.get("authorization"), "Bearer visitor.session.token");
    return Response.json([{ id: "member-visible-row" }]);
  });
  const request = supabaseFunctionRequest(schema, { table: "notes", action: "select" }, false);
  assert.deepEqual(await querySupabaseFunction({
    url: "https://fixture.supabase.co", key: "public-fixture", token: "visitor.session.token",
  }, request), { rows: [{ id: "member-visible-row" }], affectedRows: 1 });
});

test("a Supabase session is sealed to one invocation and a reconnect changes its backend epoch", t => {
  const env = {
    BUMP_LOCAL_MODE: "true", BUMP_DATABASE_ADMIN_URL: "postgresql://127.0.0.1/fixture",
    BUMP_DATABASE_ROLE_SECRET: "test-key-test-key-test-key-test-key",
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const binding = { _id: "connection", projectRef: "ref", publishableKey: "fixture", updatedAt: new Date(0) };
  const authEpoch = supabaseFunctionEpoch(binding);
  assert.ok(authEpoch < 0);
  assert.notEqual(authEpoch, supabaseFunctionEpoch({ ...binding, updatedAt: new Date(1) }));
  const context: InvocationContext = {
    projectId: "project", name: "read", version: "version", invocationId: "invocation",
    leaseOwner: "lease", authEpoch, caller: { kind: "user", identity: { id: "visitor" } },
  };
  context.supabaseSession = sealSupabaseFunctionToken(context, "visitor.session.token");
  assert.ok(!context.supabaseSession.includes("visitor.session.token"));
  assert.equal(openSupabaseFunctionToken(context), "visitor.session.token");
  assert.throws(() => openSupabaseFunctionToken({ ...context, invocationId: "another-invocation" }), /Sign in/);
});
