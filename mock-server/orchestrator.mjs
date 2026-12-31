import { randomUUID } from "node:crypto";
import { scaled } from "./config.mjs";
import { createGenerationPlan, scenarioFlags } from "./scenarios.mjs";
import {
  closeSessionPeers,
  livePreviewUrl,
  notifyLiveReload,
  sendToSession,
} from "./runtime.mjs";
import { mockStore } from "./store.mjs";

const activeControllers = new Map();
const now = () => new Date().toISOString();

const wait = (milliseconds, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, scaled(milliseconds));
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

function chunks(text) {
  const words = text.split(/(\s+)/).filter(Boolean);
  const result = [];
  for (let index = 0; index < words.length; index += 3) result.push(words.slice(index, index + 3).join(""));
  return result;
}

async function streamText(project, requestId, text, signal) {
  for (const content of chunks(text)) {
    await wait(55, signal);
    sendToSession(project.sessionId, {
      type: "stream_chunk",
      requestId,
      data: { type: "content", content },
    });
  }
}

function emitUsage(project, requestId, prompt, output) {
  const inputTokens = Math.max(12, Math.ceil(prompt.length / 4));
  const outputTokens = Math.max(24, Math.ceil(output.length / 4));
  const creditsUsed = Math.max(1, Math.ceil((inputTokens + outputTokens) / 850));

  project.creditsConsumed = (project.creditsConsumed ?? 0) + creditsUsed;
  project.creditsBalance = Math.max(0, (project.creditsBalance ?? 10) - creditsUsed);
  mockStore.update(project);

  sendToSession(project.sessionId, {
    type: "metrics",
    requestId,
    data: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      durationMs: 1400 + outputTokens * 3,
    },
  });
  sendToSession(project.sessionId, {
    type: "credits_updated",
    requestId,
    data: {
      creditsBalance: project.creditsBalance,
      creditsConsumed: project.creditsConsumed,
      creditsRemaining: project.creditsBalance,
    },
  });
}

function requestStatus(project, requestId, status, metadata = undefined) {
  project.activeRequest = status === "completed" || status === "cancelled" || status === "error"
    ? null
    : { requestId, status, buildDetected: Boolean(metadata?.buildDetected || project.activeRequest?.buildDetected) };
  mockStore.update(project);
  sendToSession(project.sessionId, {
    type: "request_status",
    requestId,
    data: { status, ...(metadata ? { metadata } : {}) },
  });
}

function upsertFile(files, change) {
  return [
    ...files.filter((file) => file.path !== change.path),
    {
      path: change.path,
      content: change.content,
      language: change.language,
      updatedAt: now(),
    },
  ];
}

function createTasks(plan) {
  const fileTasks = plan.changes.slice(0, 7).map((change, index) => ({
    id: `file-${index + 1}`,
    title: `${change.action === "write" ? "Create" : "Update"} ${change.path}`,
    status: "todo",
  }));
  return [
    { id: "plan", title: "Plan the requested experience", status: "in_progress" },
    ...fileTasks,
    { id: "build", title: "Build and verify the project", status: "todo" },
    { id: "publish", title: "Save checkpoint and update cloud preview", status: "todo" },
  ];
}

function setTask(project, id, status) {
  project.tasks = project.tasks.map((task) => (task.id === id ? { ...task, status } : task));
  mockStore.update(project);
  sendToSession(project.sessionId, { type: "tasks_update", tasks: project.tasks });
}

function rememberReferences(project, files) {
  const byId = new Map((project.references || []).map((file) => [file.id, file]));
  for (const file of files || []) {
    if (String(file.type || file.mimeType || "").startsWith("image/") && file.isReference) {
      byId.set(file.id, { ...file, isReference: true });
    }
  }
  project.references = [...byId.values()];
}

function addHistory(project, message) {
  project.messages.push(message);
  mockStore.update(project);
}

export function hasActiveGeneration(sessionId) {
  return activeControllers.has(sessionId);
}

export function cancelGeneration(sessionId) {
  const controller = activeControllers.get(sessionId);
  if (!controller) return false;
  controller.abort();
  return true;
}

export async function generate(project, payload) {
  if (activeControllers.has(project.sessionId)) {
    sendToSession(project.sessionId, {
      type: "error",
      code: "CONCURRENT_REQUEST",
      error: "An AI generation is already in progress for this session.",
      requestId: payload.requestId,
    });
    return;
  }

  if (project.podStatus !== "ready") {
    sendToSession(project.sessionId, {
      type: "error",
      code: "POD_NOT_READY",
      error: "Agent is waking up... Please wait.",
      requestId: payload.requestId,
    });
    return;
  }

  const requestId = payload.requestId || `req-${randomUUID()}`;
  const controller = new AbortController();
  const signal = controller.signal;
  activeControllers.set(project.sessionId, controller);
  const plan = createGenerationPlan(project, payload);
  const flags = scenarioFlags(payload.prompt || "");
  const hadSuccessfulBuild = project.hasSuccessfulBuild;
  rememberReferences(project, payload.files || []);

  const userMessage = {
    id: `user-${requestId}`,
    sender: "user",
    text: payload.prompt || "",
    files: payload.files || [],
    timestamp: now(),
    requestId,
  };
  addHistory(project, userMessage);

  sendToSession(project.sessionId, {
    type: "new_message",
    requestId,
    message: {
      role: "user",
      parts: [{ text: payload.prompt || "" }],
      requestId,
      timestamp: userMessage.timestamp,
      files: payload.files || [],
    },
  });
  sendToSession(project.sessionId, {
    type: "status_update",
    requestId,
    status: `AI working with ${payload.model || "default"}... (Preview paused)`,
    hasSuccessfulBuild: project.hasSuccessfulBuild,
  });

  try {
    requestStatus(project, requestId, "initializing");
    await wait(180, signal);
    requestStatus(project, requestId, "processing", { hasSuccessfulBuild: project.hasSuccessfulBuild });
    await streamText(project, requestId, plan.opening, signal);
    requestStatus(project, requestId, "streaming", { hasSuccessfulBuild: project.hasSuccessfulBuild });

    if (project.projectStatus === "creating") {
      project.projectStatus = "active";
      mockStore.update(project);
      sendToSession(project.sessionId, {
        type: "project_metadata_updated",
        projectId: project.projectId,
      });
    }

    if (plan.kind === "reference" || plan.kind === "chat") {
      await streamText(project, requestId, `\n\n${plan.closing}`, signal);
      addHistory(project, { id: `ai-${requestId}`, sender: "ai", text: `${plan.opening}\n\n${plan.closing}`, timestamp: now(), requestId });
      emitUsage(project, requestId, payload.prompt || "", `${plan.opening}\n\n${plan.closing}`);
      sendToSession(project.sessionId, { type: "stream_done", requestId });
      return;
    }

    project.tasks = createTasks(plan);
    mockStore.update(project);
    sendToSession(project.sessionId, { type: "tasks_update", tasks: project.tasks });
    setTask(project, "plan", "done");

    requestStatus(project, requestId, "streaming", {
      buildDetected: true,
      hasSuccessfulBuild: project.hasSuccessfulBuild,
    });

    if (hadSuccessfulBuild) {
      sendToSession(project.sessionId, {
        type: "preview_url_update",
        url: livePreviewUrl(project),
        isAlreadyRunning: true,
      });
    }

    project.workingHtml = plan.html;
    for (let index = 0; index < plan.changes.length; index += 1) {
      const change = plan.changes[index];
      const taskId = `file-${Math.min(index + 1, 7)}`;
      if (index < 7) setTask(project, taskId, "in_progress");
      await wait(plan.initial ? 260 : 360, signal);
      project.files = upsertFile(project.files, change);
      project.liveVersion += 1;
      mockStore.update(project);
      sendToSession(project.sessionId, {
        type: "ui_edit_update",
        requestId,
        edit: { path: change.path, action: change.action },
      });
      notifyLiveReload(project.projectId, project.liveVersion);
      if (index < 7) setTask(project, taskId, "done");
    }

    setTask(project, "build", "in_progress");
    const buildStepId = `build-${Date.now()}`;
    sendToSession(project.sessionId, {
      type: "build_step",
      requestId,
      step: { role: "build", status: "in-progress", stepId: buildStepId, parts: [{ text: "Phase 1: Compiling code..." }] },
    });
    await wait(650, signal);

    if (flags.buildFailure || flags.fatal) {
      sendToSession(project.sessionId, {
        type: "build_step",
        requestId,
        step: { role: "build", status: "failed", stepId: buildStepId, parts: [{ text: "Build failed." }] },
      });
      setTask(project, "build", "blocked");
      await streamText(project, requestId, "\n\nI found a build error and I’m diagnosing it now.", signal);
      if (flags.fatal) throw new Error("Mock fatal build failure. The previous static preview is still available.");

      await wait(650, signal);
      const fix = {
        path: "src/App.tsx",
        language: "tsx",
        content: 'export function App() { return <main data-recovered="true">Recovered build</main>; }',
        action: "edit",
      };
      project.files = upsertFile(project.files, fix);
      project.liveVersion += 1;
      mockStore.update(project);
      sendToSession(project.sessionId, { type: "ui_edit_update", requestId, edit: { path: fix.path, action: "edit" } });
      notifyLiveReload(project.projectId, project.liveVersion);
      setTask(project, "build", "in_progress");
      sendToSession(project.sessionId, {
        type: "build_step",
        requestId,
        step: { role: "build", status: "in-progress", stepId: `${buildStepId}-retry`, parts: [{ text: "Retrying build after fixes..." }] },
      });
      await wait(550, signal);
    }

    sendToSession(project.sessionId, {
      type: "build_step",
      requestId,
      step: { role: "build", status: "completed", stepId: buildStepId, parts: [{ text: "Build & runtime checks passed." }] },
    });
    setTask(project, "build", "done");
    project.hasSuccessfulBuild = true;
    mockStore.update(project);

    sendToSession(project.sessionId, {
      type: "preview_url_update",
      url: livePreviewUrl(project),
      isAlreadyRunning: true,
    });

    if (flags.serverRestart) {
      sendToSession(project.sessionId, {
        type: "server_restarting",
        requestId,
        reason: "Mock Vite configuration change",
      });
      await wait(850, signal);
      sendToSession(project.sessionId, {
        type: "preview_url_update",
        requestId,
        url: livePreviewUrl(project),
        reason: "server_restarted",
      });
    }

    await streamText(project, requestId, `\n\n${plan.closing}`, signal);
    addHistory(project, { id: `ai-${requestId}`, sender: "ai", text: `${plan.opening}\n\n${plan.closing}`, timestamp: now(), requestId });
    emitUsage(project, requestId, payload.prompt || "", `${plan.opening}\n\n${plan.closing}`);
    sendToSession(project.sessionId, { type: "stream_done", requestId });

    setTask(project, "publish", "in_progress");
    sendToSession(project.sessionId, {
      type: "build_step",
      requestId,
      step: { role: "publish", status: "in-progress", id: `publish-${Date.now()}`, label: "Uploading to cloud preview..." },
    });

    const checkpoint = {
      id: `checkpoint-${randomUUID()}`,
      title: (payload.prompt || "Builder update").slice(0, 80),
      createdAt: now(),
      files: structuredClone(project.files),
      html: project.workingHtml,
    };
    project.checkpoints.unshift(checkpoint);
    await wait(700, signal);

    if (!flags.publishFailure) {
      project.staticHtml = project.workingHtml;
      project.staticVersion += 1;
    }
    mockStore.update(project);
    setTask(project, "publish", flags.publishFailure ? "blocked" : "done");
    sendToSession(project.sessionId, {
      type: "internal_preview_updated",
      projectId: project.aiProjectId,
      ...(!flags.publishFailure ? {} : { success: false }),
    });

    if (flags.disconnect) closeSessionPeers(project.sessionId);
  } catch (error) {
    if (signal.aborted) {
      sendToSession(project.sessionId, { type: "status_update", requestId, status: "AI generation stopped by user." });
      sendToSession(project.sessionId, { type: "stream_done", requestId });
      requestStatus(project, requestId, "cancelled", {
        buildDetected: Boolean(project.activeRequest?.buildDetected),
        hasSuccessfulBuild: project.hasSuccessfulBuild,
      });
      sendToSession(project.sessionId, {
        type: "internal_preview_updated",
        projectId: project.aiProjectId,
      });
    } else {
      const message = error instanceof Error ? error.message : "Mock generation failed.";
      sendToSession(project.sessionId, { type: "error", requestId, error: message });
      requestStatus(project, requestId, "error", {
        buildDetected: Boolean(project.activeRequest?.buildDetected),
        hasSuccessfulBuild: project.hasSuccessfulBuild,
      });
      sendToSession(project.sessionId, {
        type: "internal_preview_updated",
        projectId: project.aiProjectId,
        success: false,
      });
    }
  } finally {
    project.activeRequest = null;
    mockStore.update(project);
    activeControllers.delete(project.sessionId);
  }
}
