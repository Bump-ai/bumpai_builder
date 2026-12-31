import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

function waitForEvent(events, predicate, timeoutMs = 10_000) {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const interval = setInterval(() => {
      const event = events.find(predicate);
      if (event) {
        clearInterval(interval);
        resolve(event);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(interval);
        reject(new Error(`Timed out waiting for event. Received: ${events.map((item) => item.type).join(", ")}`));
      }
    }, 10);
  });
}

test("mock server reproduces first-build and follow-up Web-App lifecycle", { timeout: 20_000 }, async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "bump-builder-contract-"));
  const child = spawn(process.execPath, ["mock-server/index.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MOCK_BUILDER_HOST: "127.0.0.1",
      MOCK_BUILDER_PORT: "0",
      MOCK_BUILDER_TIME_SCALE: "0.01",
      MOCK_BUILDER_DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  child.stdout.on("data", (chunk) => {
    serverOutput += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    serverOutput += chunk.toString();
  });

  const events = [];
  let socket;
  try {
    const startedAt = Date.now();
    let baseUrl;
    while (!(baseUrl = serverOutput.match(/\[MockBuilderServer\] REST: (http:\/\/127\.0\.0\.1:\d+)\r?\n/)?.[1])) {
      if (child.exitCode !== null) throw new Error(`Mock server exited early:\n${serverOutput}`);
      if (Date.now() - startedAt > 5_000) throw new Error(`Mock server did not start:\n${serverOutput}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const bootstrapResponse = await fetch(`${baseUrl}/api/mock/projects/contract-project/ensure`, {
      method: "POST",
    });
    assert.equal(bootstrapResponse.status, 200);
    const bootstrap = await bootstrapResponse.json();

    socket = new WebSocket(baseUrl.replace("http:", "ws:") + "/builder");
    socket.addEventListener("message", (message) => events.push(JSON.parse(String(message.data))));
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });

    socket.send(JSON.stringify({ type: "authenticate", token: "mock-builder-token" }));
    await waitForEvent(events, (event) => event.type === "authenticated");
    socket.send(JSON.stringify({ type: "register", sessionId: bootstrap.sessionId }));
    await waitForEvent(events, (event) => event.type === "pod_status" && event.status === "ready");

    const firstRequestId = "req-first-build";
    const beforeFirstBuild = events.length;
    socket.send(JSON.stringify({
      type: "generate",
      payload: {
        requestId: firstRequestId,
        prompt: "Create a car dealership website",
        sessionId: bootstrap.sessionId,
        projectId: bootstrap.projectId,
        files: [],
        model: "gemini-3.1-pro-preview",
      },
    }));
    await waitForEvent(
      events,
      (event) => event.type === "internal_preview_updated" && event.sequence > 0,
    );

    const firstEvents = events.slice(beforeFirstBuild);
    assert.ok(firstEvents.some((event) => event.type === "new_message"));
    assert.ok(firstEvents.some((event) => event.type === "request_status" && event.data?.status === "initializing"));
    assert.ok(firstEvents.some((event) => event.type === "ui_edit_update"));
    assert.ok(firstEvents.some((event) => event.type === "tasks_update"));
    assert.ok(firstEvents.some((event) =>
      event.type === "build_step" && event.step?.role === "build" && event.step?.status === "completed"
    ));
    assert.ok(firstEvents.some((event) =>
      event.type === "build_step" && event.step?.role === "publish" && event.step?.label
    ));
    assert.ok(firstEvents.some((event) => event.type === "stream_done"));
    assert.ok(firstEvents.some((event) => event.type === "metrics" && event.data?.totalTokens > 0));
    assert.ok(firstEvents.some((event) => event.type === "credits_updated" && event.data?.creditsRemaining === 9));
    assert.equal(
      firstEvents.some((event) => event.type === "request_status" && event.data?.status === "completed"),
      false,
    );
    const firstInternal = firstEvents.find((event) => event.type === "internal_preview_updated");
    assert.equal("url" in firstInternal, false);
    assert.equal("version" in firstInternal, false);

    await new Promise((resolve) => setTimeout(resolve, 30));
    const beforeFollowUp = events.length;
    const secondRequestId = "req-follow-up";
    socket.send(JSON.stringify({
      type: "generate",
      payload: {
        requestId: secondRequestId,
        prompt: "Make the buttons blue",
        sessionId: bootstrap.sessionId,
        projectId: bootstrap.projectId,
        files: [],
        model: "gemini-3.1-pro-preview",
      },
    }));
    await waitForEvent(
      events,
      (event) => event.type === "internal_preview_updated" && event.sequence > firstInternal.sequence,
    );
    const followUp = events.slice(beforeFollowUp);
    const liveIndex = followUp.findIndex((event) => event.type === "preview_url_update");
    const editIndex = followUp.findIndex((event) => event.type === "ui_edit_update");
    assert.ok(liveIndex >= 0, "follow-up generation must switch to the live pod preview");
    assert.ok(editIndex > liveIndex, "live preview must be active before follow-up file edits");

    const fileTreeStart = events.length;
    socket.send(JSON.stringify({ type: "getprojectfiles" }));
    const fileTreeEvent = await waitForEvent(
      events,
      (event) => event.type === "projectfilesupdate" && events.indexOf(event) >= fileTreeStart,
    );
    assert.ok(fileTreeEvent.payload.some((node) => node.type === "directory"));
    assert.equal(fileTreeEvent.payload.some((node) => "content" in node), false);
  } finally {
    socket?.close();
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 2_000);
    });
    rmSync(dataDir, { recursive: true, force: true });
  }
});
