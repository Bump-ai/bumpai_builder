// Complete preset evidence for the older tables used by the native integration suite.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { expectedAccess } from "../server/services/app-database/access.ts";
import { testDatabaseAccess } from "../server/services/app-database/access-tests.ts";
export async function testPresetAccessEvidence(projectId, schema) {
  const tables = schema.tables.filter((t) => !t.rules),
    fixtures = [],
    cases = [];
  const names = new Map(
    schema.tables
      .filter((t) => !t.viewOf)
      .map((t, i) => [t.name, "preset_" + i]),
  );
  const values = (table, write = false, inserting = false) =>
    Object.fromEntries(
      table.columns
        .filter(
          (c) =>
            !["id", "user_id", "created_at"].includes(c.name) &&
            !c.onUpdate &&
            (write
              ? (
                  table.writable?.update ?? table.columns.map((c) => c.name)
                ).includes(c.name)
              : !c.nullable && !c.default),
        )
        .map((c) => {
          let v =
            c.allowedValues?.[0] ??
            (c.type === "text"
              ? "Synthetic " + (write ? "write" : inserting ? "new" : "row")
              : c.type === "uuid"
                ? randomUUID()
                : c.type === "boolean"
                  ? false
                  : c.type === "jsonb"
                    ? {}
                    : c.type === "timestamp with time zone"
                      ? "2030-01-15T12:00:00.000Z"
                      : (c.minimum ?? Math.min(0, c.maximum ?? 0)));
          if (c.type === "text")
            v = String(v)
              .padEnd(c.minLength ?? 0, "x")
              .slice(0, c.maxLength ?? 1000);
          if (c.accountReference) v = { actor: "alice" };
          if (c.references) v = { fixture: names.get(c.references.table) };
          return [c.name, v];
        }),
    );
  const addFixture = (table) => {
    if (table.viewOf || fixtures.some((f) => f.table === table.name)) return;
    for (const c of table.columns)
      if (c.references)
        addFixture(schema.tables.find((t) => t.name === c.references.table));
    fixtures.push({
      name: names.get(table.name),
      table: table.name,
      actor: "alice",
      values: values(table),
    });
  };
  for (const table of tables) addFixture(table);
  for (const table of tables) {
    const base = table.viewOf ?? table.name;
    if (table.allowGuests)
      fixtures.push({
        name: names.get(base) + "_guest",
        table: base,
        actor: "guestalice",
        values: values(schema.tables.find((t) => t.name === base)),
      });
    for (const action of table.permissions ?? [
      "select",
      "insert",
      "update",
      "delete",
    ]) {
      const actors =
        action === "insert" ? ["alice", null] : ["alice", "bob", null];
      if (table.allowGuests)
        actors.push("guestalice", ...(action === "insert" ? [] : ["guestbob"]));
      for (const actor of actors) {
        const role =
          actor === null
            ? "anonymous"
            : actor === "alice"
              ? "owner"
              : actor === "guestalice"
                ? "guest_owner"
                : actor === "guestbob"
                  ? "guest_other"
                  : "other_member";
        const allowed = expectedAccess(table, role, action);
        assert.equal(typeof allowed, "boolean");
        cases.push({
          name: `${table.name} ${action} ${role}`,
          actor,
          query: {
            table: table.name,
            action,
            ...(action === "insert"
              ? {}
              : {
                  filters: {
                    id: {
                      fixture:
                        names.get(base) +
                        (role === "guest_owner" ? "_guest" : ""),
                    },
                  },
                }),
            ...(["insert", "update"].includes(action)
              ? {
                  values: values(
                    table,
                    action === "update",
                    action === "insert",
                  ),
                }
              : {}),
          },
          expected: allowed ? { rowCount: 1 } : { denied: true },
        });
      }
    }
  }
  assert.ok(fixtures.length <= 32);
  for (let i = 0; i < cases.length; i += 48) {
    const result = await testDatabaseAccess(projectId, {
      expectedRevision: schema.revision,
      actors: ["alice", "bob", "guestalice", "guestbob"],
      guests: ["guestalice", "guestbob"],
      fixtures,
      cases: cases.slice(i, i + 48),
    });
    assert.equal(
      result.passed,
      true,
      JSON.stringify(result.cases.filter((c) => !c.passed)),
    );
  }
}
