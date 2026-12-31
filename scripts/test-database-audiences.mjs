import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  applyDatabaseMigration,
  getDatabaseSchema,
  parseTableDefinitions,
} from "../server/services/app-database/schema.ts";
import { runtimeQuery } from "../server/services/app-database/runtime.ts";
import { testDatabaseAccess } from "../server/services/app-database/access-tests.ts";
import { databaseCapabilities } from "../server/services/app-database/capabilities.ts";
import { planDatabaseAccess } from "../server/services/app-database/access.ts";

/** Runs only inside the parent suite's randomly named disposable project. */
export async function testDatabaseAudiences(projectId, pass) {
  const rules = databaseCapabilities("policies").details.relatedActivity;
  const current = await getDatabaseSchema(projectId);
  const definitions = parseTableDefinitions([
    {
      name: "events",
      access: "public_read",
      columns: [
        { name: "title", type: "text", nullable: false },
        {
          name: "status",
          type: "text",
          nullable: false,
          allowedValues: ["active", "cancelled"],
        },
      ],
      rules: {
        select: { op: "public" },
        insert: { op: "owner" },
        update: { using: { op: "owner" }, check: { op: "owner" } },
        delete: { op: "owner" },
      },
    },
    {
      name: "attendance",
      access: "private",
      columns: [
        {
          name: "event_id",
          type: "uuid",
          nullable: false,
          references: { table: "events", column: "id", scope: "shared" },
        },
      ],
      rules: {
        ...rules,
        update: { using: { op: "owner" }, check: { op: "owner" } },
        delete: { op: "owner" },
      },
    },
  ]);
  const expectations = definitions.flatMap((t) =>
    [
      ["owner", "select", true],
      ["other_member", "select", t.name === "events"],
      ["anonymous", "select", t.name === "events"],
      ["other_member", "update", false],
    ].map(([actor, action, allowed]) => ({
      table: t.name,
      actor,
      action,
      allowed,
      scenario: "Unrelated visitor outside any event relationship",
    })),
  );
  const plan = planDatabaseAccess(
    projectId,
    "local-audience-test",
    definitions,
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Public events with attendance visible only to attendees and organizers, and closed-event insertion denied.",
      expectations,
      context: {
        audiences: [
          {
            table: "events",
            audience: "public",
            reason: "Visitors browse events without signing in.",
          },
          {
            table: "attendance",
            audience: "related",
            reason:
              "Only attendees and their event organizers can read attendance.",
          },
        ],
        stateChecks: [],
      },
    },
  );
  const updated = await applyDatabaseMigration(
    projectId,
    definitions,
    current.revision,
    { planId: plan.planId, actor: "local-audience-test" },
  );
  const organizer = { id: randomBytes(12).toString("hex") },
    attendee = { id: randomBytes(12).toString("hex") },
    outsider = { id: randomBytes(12).toString("hex") };
  const create = (table, values, actor) =>
    runtimeQuery(projectId, { table, action: "insert", values }, actor);
  const active = (
    await create("events", { title: "Active", status: "active" }, organizer)
  ).rows[0];
  const cancelled = (
    await create(
      "events",
      { title: "Cancelled", status: "cancelled" },
      organizer,
    )
  ).rows[0];
  const attendance = (
    await create("attendance", { event_id: active.id }, attendee)
  ).rows[0];
  for (const actor of [attendee, organizer])
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "attendance",
            action: "select",
            filters: { id: attendance.id },
          },
          actor,
        )
      ).rowCount,
      1,
    );
  for (const actor of [outsider, null])
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "attendance",
            action: "select",
            filters: { id: attendance.id },
          },
          actor,
        )
      ).rowCount,
      0,
    );
  await assert.rejects(
    create("attendance", { event_id: cancelled.id }, attendee),
    (e) => e.code === "42501",
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        {
          table: "attendance",
          action: "delete",
          filters: { id: attendance.id },
        },
        outsider,
      )
    ).rowCount,
    0,
  );
  pass(
    "Capability example enforces related attendee/organizer visibility, denies unrelated members and anonymous access, and rejects cancelled-parent writes in real PostgreSQL",
  );
  const report = await testDatabaseAccess(projectId, {
    expectedRevision: updated.revision,
    actors: ["organizer", "attendee", "outsider"],
    fixtures: [
      {
        name: "active",
        table: "events",
        actor: "organizer",
        values: { title: "Synthetic active", status: "active" },
      },
      {
        name: "cancelled",
        table: "events",
        actor: "organizer",
        values: { title: "Synthetic cancelled", status: "cancelled" },
      },
      {
        name: "attendance",
        table: "attendance",
        actor: "attendee",
        values: { event_id: { fixture: "active" } },
      },
    ],
    cases: [
      {
        name: "active parent permits insert",
        actor: "attendee",
        query: {
          table: "attendance",
          action: "insert",
          values: { event_id: { fixture: "active" } },
        },
        expected: { rowCount: 1 },
      },
      {
        name: "cancelled parent denies insert",
        actor: "attendee",
        query: {
          table: "attendance",
          action: "insert",
          values: { event_id: { fixture: "cancelled" } },
        },
        expected: { denied: true },
      },
      ...[
        ["attendee", true],
        ["organizer", true],
        ["outsider", false],
        [null, false],
      ].map(([actor, allowed]) => ({
        name: `related read ${actor || "anonymous"}`,
        actor,
        query: {
          table: "attendance",
          action: "select",
          filters: { id: { fixture: "attendance" } },
        },
        expected: allowed ? { rowCount: 1 } : { denied: true },
      })),
    ],
  });
  assert.equal(report.passed, true);
  assert.equal(report.fixturesRolledBack, true);
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        {
          table: "events",
          action: "select",
          filters: { title: "Synthetic active" },
        },
        null,
      )
    ).rowCount,
    0,
  );
  pass(
    "Agent-defined lifecycle and related-person scenarios execute real rollback-only policy tests without persisting fixtures",
  );
}
