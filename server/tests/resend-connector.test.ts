import assert from "node:assert/strict";
import test from "node:test";
import { checkedMessage, verifyResendKey } from "../services/resend/provider.js";
import { readConnectorRequest, readProjectConnectorIds } from "../../src/lib/builder/connectors.js";
import { connectorTimelineResult, describeRunTool, publicShellCommand } from "../services/runTimeline.js";
import { waitingForResend, builderRunTitle } from "../services/builderRunTitle.js";
import type { ChatMessage } from "../models.js";

test("first-build finalization recognizes a Resend link or send approval in the current run", () => {
  const id = "a".repeat(24);
  for (const card of [
    { kind: "link", connector: "resend", id, name: "Resend", description: "Connect" },
    { kind: "resend-approval", connectionId: id, id, name: "Resend", description: "Review email" },
  ]) {
    const entry: ChatMessage = { role: "status", requestId: "current", stepId: "connector-request-current-" + id,
      content: JSON.stringify(card), timestamp: new Date() };
    assert.equal(waitingForResend([entry], "current"), true);
    assert.equal(waitingForResend([entry], "previous"), false);
    assert.equal(waitingForResend([{ ...entry, stepId: "assistant-message" }], "current"), false);
    assert.equal(builderRunTitle([entry], "current", "completed", true, false),
      card.kind === "link" ? "Waiting for connector access" : "Waiting for approval");
  }
});

test("Resend key validation recognizes sending-only credentials without sending a message", async (t) => {
  const key = "re_fixture_test_key_only";
  let status = 401,
    code = "restricted_api_key";
  const fetch = t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(new URL(String(url)).pathname, "/domains");
    assert.equal(init?.method || "GET", "GET");
    return Response.json({ name: code }, { status });
  });
  assert.equal(await verifyResendKey(key), "emails:send");
  status = 200;
  assert.equal(await verifyResendKey(key), "full_access");
  status = 403;
  await assert.rejects(verifyResendKey(key), /rejected/);
  status = 401;
  code = "validation_error";
  await assert.rejects(verifyResendKey(key), /rejected/);
  status = 429;
  await assert.rejects(verifyResendKey(key), /temporarily/);
  await assert.rejects(verifyResendKey("incorrect"), /valid Resend/);
  assert.equal(fetch.mock.calls.length, 5);
});
test("Resend sends only reviewed fields and requires a single address", () => {
  const message = { from: "from@example.com", to: "to@example.com", text: "A receipt", subject: "Receipt" };
  assert.deepEqual(checkedMessage({ ...message, bcc: "other@example.com" }), message);
  for (const to of [
    ["to@example.com"],
    "one@example.com,two@example.com",
    "x\r\nBcc:recipient@example.com",
  ]) {
    assert.throws(() => checkedMessage({ ...message, to }));
  }
});
test("Resend cards and timeline use safe metadata", () => {
  const id = "a".repeat(24);
  assert.deepEqual(readProjectConnectorIds(["resend"]), ["resend"]);
  assert.equal(
    readConnectorRequest({
      kind: "resend-approval",
      id,
      connectionId: id,
      name: "Resend",
      description: "Review email",
    })?.kind,
    "resend-approval",
  );
  assert.equal(
    describeRunTool("call_gateway_connection", { operation: "resend_configuration" })?.label,
    "Checked Resend connection",
  );
  assert.equal(
    connectorTimelineResult("call_gateway_connection", {
      success: true,
      connector: "resend",
      connection: { name: "Demo", credential: "private" },
    })?.text,
    "Connected to Demo",
  );
  assert.doesNotMatch(publicShellCommand("curl re_fixture_test_key_only") || "", /re_fixture/);
});
