import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_DATA_SETUP,
  dataSetupStorageKey,
  hasFreshDataSetupProof,
  isVerifiedDataSetup,
  parseDataSetupDraft,
} from "../src/components/builder/data/data-setup-state.ts";

const pending = {
  requestedAt: 1000,
  baselineStatus: "not_installed",
  baselineRevision: "build-1",
  failed: false,
};

const ready = {
  status: "ready",
  requiredTables: [{ name: "tasks", accessMode: "private" }],
  previewHasData: true,
  previewVerified: true,
  buildRevision: "build-2",
};

const restore = (value) => parseDataSetupDraft(JSON.stringify(value));

test("missing, malformed and unsupported drafts fall back to setup defaults", () => {
  for (const raw of [null, "", "{broken", "null", "[]", "true", "42", "{}", '{"version":2}']) {
    assert.equal(parseDataSetupDraft(raw), null, String(raw));
    assert.deepEqual(parseDataSetupDraft(raw) ?? DEFAULT_DATA_SETUP, DEFAULT_DATA_SETUP);
  }
});

test("unknown draft fields are discarded and invalid choices use safe defaults", () => {
  assert.deepEqual(restore({
    version: 1,
    description: { unexpected: "value" },
    accessMode: "everyone-can-write",
    copyExamples: true,
    step: 99,
    pending: "invalid",
    customerRecords: [{ name: "should not be restored" }],
    credentials: "should not be restored",
  }), DEFAULT_DATA_SETUP);
});

test("automatic setup starts with no required description or sample copying", () => {
  assert.equal(DEFAULT_DATA_SETUP.description, "");
  assert.equal(DEFAULT_DATA_SETUP.accessMode, "auto");
  assert.equal(DEFAULT_DATA_SETUP.copyExamples, false);
  assert.deepEqual(restore(DEFAULT_DATA_SETUP), DEFAULT_DATA_SETUP);
  assert.equal(restore({ version: 1 }).description, "");
  assert.equal(restore({ ...DEFAULT_DATA_SETUP, description: "  " }).description, "  ");
});

test("setup restores public choices without enabling example copying for private data", () => {
  for (const accessMode of ["auto", "private", "public_read", "mixed"]) {
    const draft = restore({
      ...DEFAULT_DATA_SETUP,
      description: "Save tasks and resources.",
      accessMode,
      copyExamples: true,
      step: 3,
    });
    assert.equal(draft.description, "Save tasks and resources.");
    assert.equal(draft.accessMode, accessMode);
    assert.equal(draft.copyExamples, accessMode !== "private");
    assert.equal(draft.step, 3);
  }
  assert.equal(restore({ ...DEFAULT_DATA_SETUP, accessMode: "mixed", copyExamples: "true" }).copyExamples, false);
});

test("draft input, description and saved revision have bounded sizes", () => {
  assert.equal(parseDataSetupDraft("x".repeat(12_001)), null);
  assert.equal(restore({ ...DEFAULT_DATA_SETUP, description: "x".repeat(2500) }).description.length, 2000);
  const draft = restore({ ...DEFAULT_DATA_SETUP, pending: { ...pending, baselineRevision: "x".repeat(201) } });
  assert.equal(draft.pending.baselineRevision, null);
});

test("malformed pending requests cannot be restored as accepted builds", () => {
  for (const invalidPending of [
    [],
    {},
    { ...pending, requestedAt: 0 },
    { ...pending, requestedAt: -1 },
    { ...pending, requestedAt: "1000" },
    { ...pending, requestedAt: Infinity },
    { ...pending, baselineStatus: "unknown" },
  ]) {
    assert.equal(restore({ ...DEFAULT_DATA_SETUP, pending: invalidPending }).pending, null);
  }
});

test("each project restores only the draft under its own storage key", () => {
  const first = { ...DEFAULT_DATA_SETUP, description: "Private tasks", pending };
  const second = { ...DEFAULT_DATA_SETUP, description: "Public library", accessMode: "public_read" };
  const storage = new Map([
    [dataSetupStorageKey("project-a"), JSON.stringify(first)],
    [dataSetupStorageKey("project-b"), JSON.stringify(second)],
  ]);

  assert.notEqual(dataSetupStorageKey("project-a"), dataSetupStorageKey("project-b"));
  assert.deepEqual(parseDataSetupDraft(storage.get(dataSetupStorageKey("project-a"))), first);
  assert.deepEqual(parseDataSetupDraft(storage.get(dataSetupStorageKey("project-b"))), second);
  assert.equal(parseDataSetupDraft(storage.get(dataSetupStorageKey("project-c")) ?? null), null);
});

test("completion requires a ready status with verified saved preview data", () => {
  assert.equal(isVerifiedDataSetup(ready), true);
  for (const installation of [
    null,
    ...["not_installed", "needs_rebuild", "unavailable"].map((status) => ({ ...ready, status })),
    { ...ready, previewHasData: false },
    { ...ready, previewHasData: null },
    { ...ready, previewVerified: false },
    { ...ready, previewVerified: undefined },
  ]) {
    assert.equal(isVerifiedDataSetup(installation), false);
    assert.equal(hasFreshDataSetupProof(pending, installation), false);
  }
});

test("an unchanged build revision never completes a pending request", () => {
  for (const baselineStatus of ["not_installed", "ready", "needs_rebuild", "unavailable"]) {
    assert.equal(hasFreshDataSetupProof({
      ...pending,
      baselineStatus,
      baselineRevision: ready.buildRevision,
    }, ready), false, baselineStatus);
  }
});

test("fresh verified build proof needs a real revision, even without a baseline", () => {
  for (const baselineRevision of [pending.baselineRevision, null]) {
    const request = { ...pending, baselineRevision };
    assert.equal(hasFreshDataSetupProof(request, ready), true);
    for (const buildRevision of [undefined, null, ""]) {
      assert.equal(hasFreshDataSetupProof(request, { ...ready, buildRevision }), false);
    }
  }
});

test("failed pending state survives reload and rejects later verified revisions", () => {
  const failedDraft = restore({ ...DEFAULT_DATA_SETUP, step: 3, pending: { ...pending, failed: true } });
  assert.equal(failedDraft.pending.failed, true);
  assert.equal(hasFreshDataSetupProof(failedDraft.pending, ready), false);

  const editedDraft = restore({ ...failedDraft, step: 2, description: "Updated choices" });
  assert.equal(editedDraft.pending.failed, true);
  assert.equal(hasFreshDataSetupProof(editedDraft.pending, { ...ready, buildRevision: "build-3" }), false);
});

test("an explicit new pending request clears failure but still requires its own fresh revision", () => {
  const failedDraft = restore({ ...DEFAULT_DATA_SETUP, pending: { ...pending, failed: true } });
  const retriedDraft = restore({
    ...failedDraft,
    step: 3,
    pending: {
      requestedAt: 2000,
      baselineStatus: ready.status,
      baselineRevision: ready.buildRevision,
      failed: false,
    },
  });

  assert.equal(retriedDraft.pending.failed, false);
  assert.equal(failedDraft.pending.failed, true);
  assert.equal(hasFreshDataSetupProof(retriedDraft.pending, ready), false);
  assert.equal(hasFreshDataSetupProof(retriedDraft.pending, { ...ready, buildRevision: "build-3" }), true);
});

test("legacy pending drafts restore only the explicit failure boolean", () => {
  for (const failed of [undefined, false, "true", 1]) {
    const draft = restore({ ...DEFAULT_DATA_SETUP, pending: { ...pending, failed, unknown: "discard" } });
    assert.deepEqual(draft.pending, pending);
  }
});
