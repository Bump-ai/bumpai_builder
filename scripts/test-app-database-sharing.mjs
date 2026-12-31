import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { planDatabaseAccess } from "../server/services/app-database/access.ts";
import {
  applyDatabaseMigration,
  getDatabaseSchema,
  parseTableDefinitions,
} from "../server/services/app-database/schema.ts";
import { runtimeQuery } from "../server/services/app-database/runtime.ts";
export async function testDatabaseSharing(projectId, otherProject, pass) {
  const a = { id: randomBytes(12).toString("hex"), kind: "member" },
    b = { id: randomBytes(12).toString("hex"), kind: "member" },
    guest = { id: randomBytes(12).toString("hex"), kind: "guest" };
  const actor = "local-sharing-fixture";
  const before = await getDatabaseSchema(projectId);
  const original = [
    {
      name: "forum_posts",
      access: "private",
      columns: [{ name: "body", type: "text", nullable: false }],
    },
    {
      name: "forum_replies",
      access: "private",
      columns: [
        { name: "body", type: "text", nullable: false },
        {
          name: "post_id",
          type: "uuid",
          nullable: false,
          references: {
            table: "forum_posts",
            column: "id",
            onDelete: "cascade",
          },
        },
      ],
    },
  ];
  await applyDatabaseMigration(projectId, original, before.revision);
  const postA = (
    await runtimeQuery(
      projectId,
      {
        table: "forum_posts",
        action: "insert",
        values: { body: "A fixture post" },
      },
      a,
    )
  ).rows[0];
  const postB = (
    await runtimeQuery(
      projectId,
      {
        table: "forum_posts",
        action: "insert",
        values: { body: "B fixture post" },
      },
      b,
    )
  ).rows[0];
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "forum_posts", action: "select" },
        b,
      )
    ).rows.length,
    1,
  );
  const oldReply = (
    await runtimeQuery(
      projectId,
      {
        table: "forum_replies",
        action: "insert",
        values: { body: "Original A reply", post_id: postA.id },
      },
      a,
    )
  ).rows[0];
  await assert.rejects(
    runtimeQuery(
      projectId,
      {
        table: "forum_replies",
        action: "insert",
        values: { body: "Blocked before repair", post_id: postA.id },
      },
      b,
    ),
  );
  const current = await getDatabaseSchema(projectId);
  const proposed = original.map((t) => ({
    ...t,
    access: "member_read",
    columns: t.columns.map((c) =>
      c.references
        ? { ...c, references: { ...c.references, scope: "shared" } }
        : c,
    ),
  }));
  const tables = parseTableDefinitions(proposed);
  const expectations = tables.flatMap((t) => [
    { table: t.name, actor: "owner", action: "select", allowed: true },
    { table: t.name, actor: "other_member", action: "select", allowed: true },
    { table: t.name, actor: "anonymous", action: "select", allowed: false },
    { table: t.name, actor: "other_member", action: "update", allowed: false },
    { table: t.name, actor: "owner", action: "insert", allowed: true },
  ]);
  const input = {
    expectedRevision: current.revision,
    purpose:
      "Signed-in forum members read each other’s posts and reply with their own identities.",
    expectations,
  };
  assert.throws(
    () =>
      planDatabaseAccess(
        projectId,
        actor,
        parseTableDefinitions(original),
        current,
        input,
      ),
    /intent conflicts/,
  );
  const plan = planDatabaseAccess(projectId, actor, tables, current, input);
  await assert.rejects(
    applyDatabaseMigration(projectId, proposed, current.revision),
  );
  await assert.rejects(
    applyDatabaseMigration(projectId, proposed, current.revision, {
      planId: plan.planId,
      actor: "intruder",
    }),
  );
  await assert.rejects(
    applyDatabaseMigration(
      projectId,
      proposed.map((t) => ({ ...t, access: "public_read" })),
      current.revision,
      { planId: plan.planId, actor },
    ),
  );
  const migrated = await applyDatabaseMigration(
    projectId,
    proposed,
    current.revision,
    { planId: plan.planId, actor },
  );
  assert.equal(migrated.revision, current.revision + 1);
  assert.ok(migrated.tables.every((t) => t.verified));
  assert.equal(migrated.accessReview.expectations.length, expectations.length);
  assert.equal(
    (
      await applyDatabaseMigration(projectId, proposed, current.revision, {
        planId: plan.planId,
        actor,
      })
    ).revision,
    migrated.revision,
  );
  assert.equal(
    (
      await applyDatabaseMigration(projectId, plan.tables, current.revision, {
        planId: plan.planId,
        actor,
      })
    ).revision,
    migrated.revision,
  );
  pass(
    "Context-bound reviewed migration preserves existing forum posts/replies and rejects plan tampering, wrong actor and unplanned sharing",
  );
  const feedA = await runtimeQuery(
      projectId,
      { table: "forum_posts", action: "select" },
      a,
    ),
    feedB = await runtimeQuery(
      projectId,
      { table: "forum_posts", action: "select" },
      b,
    );
  assert.deepEqual(
    new Set(feedA.rows.map((row) => row.id)),
    new Set([postA.id, postB.id]),
  );
  assert.deepEqual(
    new Set(feedB.rows.map((row) => row.id)),
    new Set([postA.id, postB.id]),
  );
  const reply = (
    await runtimeQuery(
      projectId,
      {
        table: "forum_replies",
        action: "insert",
        values: { post_id: postA.id, body: "B replies to A" },
      },
      b,
    )
  ).rows[0];
  assert.equal(reply.user_id, b.id);
  const replies = await runtimeQuery(
    projectId,
    {
      table: "forum_replies",
      action: "select",
      filters: { post_id: postA.id },
    },
    a,
  );
  assert.deepEqual(
    new Set(replies.rows.map((row) => row.id)),
    new Set([reply.id, oldReply.id]),
  );
  for (const identity of [undefined, guest]) {
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          { table: "forum_posts", action: "select" },
          identity,
        )
      ).rows.length,
      0,
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          { table: "forum_replies", action: "select" },
          identity,
        )
      ).rows.length,
      0,
    );
  }
  pass(
    "Actual PostgreSQL shared member feed, preserved IDs, cross-author replies and anonymous/guest read denial",
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        {
          table: "forum_posts",
          action: "update",
          filters: { id: postA.id },
          values: { body: "Stolen" },
        },
        b,
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "forum_posts", action: "delete", filters: { id: postA.id } },
        b,
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        {
          table: "forum_replies",
          action: "update",
          filters: { id: reply.id },
          values: { body: "Stolen reply" },
        },
        a,
      )
    ).rowCount,
    0,
  );
  await assert.rejects(
    runtimeQuery(
      projectId,
      {
        table: "forum_replies",
        action: "insert",
        values: { post_id: postA.id, body: "Spoofed", user_id: a.id },
      },
      b,
    ),
  );
  await assert.rejects(
    runtimeQuery(
      projectId,
      {
        table: "forum_replies",
        action: "insert",
        values: {
          post_id: "00000000-0000-4000-8000-000000000000",
          body: "Invisible parent",
        },
      },
      b,
    ),
  );
  await assert.rejects(
    runtimeQuery(otherProject, { table: "forum_posts", action: "select" }, a),
  );
  const narrow = proposed.map((t) =>
    t.name === "forum_posts" ? { ...t, permissions: [] } : t,
  );
  assert.throws(
    () =>
      planDatabaseAccess(
        projectId,
        actor,
        parseTableDefinitions(narrow),
        migrated,
        { ...input, expectedRevision: migrated.revision },
      ),
    /readable|intent conflicts/,
  );
  const unchanged = await getDatabaseSchema(projectId);
  assert.equal(unchanged.revision, migrated.revision);
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "forum_posts", action: "select", filters: { id: postA.id } },
        a,
      )
    ).rows[0].body,
    "A fixture post",
  );
  pass(
    "Shared reads retain owner-only writes, deny forged identity/invisible parents/cross-project access and reject incompatible parent permission changes",
  );
  const fresh = parseTableDefinitions([
    {
      name: "shared_children",
      access: "member_read",
      columns: [
        { name: "body", type: "text", nullable: false },
        {
          name: "parent_id",
          type: "uuid",
          nullable: true,
          references: {
            table: "shared_parents",
            column: "id",
            scope: "shared",
          },
        },
      ],
    },
    {
      name: "shared_parents",
      access: "member_read",
      columns: [{ name: "body", type: "text", nullable: false }],
    },
  ]);
  const freshSchema = await getDatabaseSchema(projectId);
  const freshCases = fresh.flatMap((t) => [
    { table: t.name, actor: "owner", action: "select", allowed: true },
    { table: t.name, actor: "other_member", action: "select", allowed: true },
    { table: t.name, actor: "anonymous", action: "select", allowed: false },
    { table: t.name, actor: "other_member", action: "update", allowed: false },
  ]);
  const freshPlan = planDatabaseAccess(projectId, actor, fresh, freshSchema, {
    expectedRevision: freshSchema.revision,
    purpose:
      "Members share independent child records with optional readable parents.",
    expectations: freshCases,
  });
  await applyDatabaseMigration(projectId, fresh, freshSchema.revision, {
    planId: freshPlan.planId,
    actor,
  });
  const parent = (
    await runtimeQuery(
      projectId,
      {
        table: "shared_parents",
        action: "insert",
        values: { body: "A parent" },
      },
      a,
    )
  ).rows[0];
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        {
          table: "shared_children",
          action: "insert",
          values: { body: "B child", parent_id: parent.id },
        },
        b,
      )
    ).rowCount,
    1,
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        {
          table: "shared_children",
          action: "insert",
          values: { body: "Optional parent", parent_id: null },
        },
        a,
      )
    ).rowCount,
    1,
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "shared_children", action: "select" },
        b,
      )
    ).rows.length,
    2,
  );
  assert.equal(
    (await getDatabaseSchema(projectId)).accessReview.expectations.length,
    expectations.length + freshCases.length,
  );
  pass(
    "Fresh shared tables create in dependency order, optional parents preserve RLS, copied plan retries deduplicate and prior access intent survives later plans",
  );
}
