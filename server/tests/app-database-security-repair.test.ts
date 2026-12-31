import test from "node:test";
import assert from "node:assert/strict";
import { ServerMockBuilderClient } from "../../src/lib/builder/server-client.js";
import { emptyMockSnapshot } from "../../src/lib/builder/mock-store.js";
import { normalizeHistory } from "../../src/lib/builder/wire-normalizer.js";
import { securityRepairActivity } from "../services/app-security/repair-activity.js";
test("security repair metadata travels separately from the short human prompt", async () => {
  const sent: any[] = [];
  const client: any = Object.assign(
    Object.create(ServerMockBuilderClient.prototype),
    {
      mode: "mock",
      authenticated: true,
      disposed: false,
      projectId: "project",
      planBuildRequestIds: new Set(),
      snapshot: {
        ...emptyMockSnapshot("project"),
        sessionId: "session",
        podStatus: "ready",
      },
      pendingInput: {
        requestId: "request",
        input: {
          prompt: "Fix 1 selected security issue.",
          securityRepairId: "b1e93209-e189-4f35-bd86-f4073fa338d0",
          files: [],
          model: "gemini-3.8-flash",
          selectedKeyId: null,
        },
      },
      sendWire(message: any) {
        sent.push(message);
      },
      emitSnapshot() {},
    },
  );
  await client.flushPendingGeneration();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.prompt, "Fix 1 selected security issue.");
  assert.equal(
    sent[0].payload.securityRepairId,
    "b1e93209-e189-4f35-bd86-f4073fa338d0",
  );
  assert.ok(!sent[0].payload.prompt.includes("repairId"));
});
test("security tool activities persist without changing build success, preview or generation phase", () => {
  const client: any = Object.assign(
    Object.create(ServerMockBuilderClient.prototype),
    {
      mode: "mock",
      snapshot: {
        ...emptyMockSnapshot("project"),
        sessionId: "session",
        phase: "generating",
        activeRequestId: "request",
        hasSuccessfulBuild: true,
        previewMode: "static",
        staticPreviewUrl: "https://preview.example.test/",
        buildDetected: false,
      },
      listeners: new Set(),
      disposed: false,
    },
  );
  const event = {
    type: "security_tool_step",
    requestId: "request",
    stepId: "security-tool-request-one",
    label: "Fetched security scan",
  };
  client.reduceWireEvent(event);
  client.reduceWireEvent(event);
  assert.equal(client.snapshot.messages.length, 1);
  assert.equal(
    client.snapshot.messages[0].activity.label,
    "Loaded the selected security findings",
  );
  assert.equal(client.snapshot.buildDetected, false);
  assert.equal(client.snapshot.hasSuccessfulBuild, true);
  assert.equal(client.snapshot.phase, "generating");
  assert.equal(client.snapshot.previewMode, "static");
  const restored = normalizeHistory([
    {
      role: "status",
      content: event.label,
      stepId: event.stepId,
      requestId: "request",
      status: "completed",
    },
  ]);
  assert.equal(restored[0].activity?.label, "Loaded the selected security findings");
  assert.equal(restored[0].kind, "activity");
  client.reduceWireEvent({
    type: "generation_settled", requestId: "request",
    runCard: { title: "Reviewed recipe access rules", savedSource: false },
  });
  assert.deepEqual(client.snapshot.runCards.request, { title: "Reviewed recipe access rules", savedSource: false });
  assert.equal(client.snapshot.previewMode, "static");
});
test("friendly tool labels describe successful security tools only", () => {
  assert.equal(
    securityRepairActivity("get_app_security_findings", '{"success":true}'),
    "Loaded the selected security findings",
  );
  assert.equal(
    securityRepairActivity("manage_app_security_finding", { success: true, finding: { id: "finding" } }),
    "Reviewed evidence for a finding",
  );
  assert.equal(securityRepairActivity("manage_app_security_finding", { success: true, outcome: "reported_fixed" }), "Recorded a proposed fix");
  for (const content of ['{"success":false}', "Tool failed", {}, null])
    assert.equal(
      securityRepairActivity("get_app_security_findings", content),
      null,
    );
  assert.equal(securityRepairActivity("read_file", { success: true }), null);
});
test("scan-only notifications are excluded from restored and live chat, while fix requests remain", () => {
  const scanId = "security-b1e93209-e189-4f35-bd86-f4073fa338d0-completed";
  const history = normalizeHistory([
    {
      role: "assistant",
      content: "Deep scan completed",
      stepId: scanId,
      requestId: scanId,
    },
    {
      role: "human",
      content: "Fix 1 selected security issue.",
      requestId: "request",
    },
  ]);
  assert.equal(history.length, 1);
  assert.equal(history[0].text, "Fix 1 selected security issue.");
  const client: any = Object.assign(
    Object.create(ServerMockBuilderClient.prototype),
    {
      mode: "mock",
      snapshot: emptyMockSnapshot("project"),
      listeners: new Set(),
      disposed: false,
    },
  );
  client.reduceWireEvent({
    type: "new_message",
    requestId: scanId,
    message: {
      role: "model",
      parts: [{ text: "Deep scan completed" }],
      requestId: scanId,
    },
  });
  assert.equal(client.snapshot.messages.length, 0);
});
