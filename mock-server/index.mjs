import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { config } from "./config.mjs";
import { acceptWebSocket } from "./lib/websocket.mjs";
import { cancelGeneration, generate, hasActiveGeneration } from "./orchestrator.mjs";
import { startPod } from "./pod-manager.mjs";
import { withPreviewBridge } from "./preview.mjs";
import {
  addLiveStream,
  fileTreePayload,
  livePreviewUrl,
  mockBaseUrl,
  mockWebSocketUrl,
  registerPeer,
  sendDirect,
  sendToSession,
  setBoundPort,
  staticPreviewUrl,
} from "./runtime.mjs";
import { mockStore } from "./store.mjs";

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    ...extra,
  };
}

function json(response, status, value) {
  response.writeHead(status, corsHeaders({ "Content-Type": "application/json; charset=utf-8" }));
  response.end(JSON.stringify(value));
}

function html(response, status, value) {
  response.writeHead(status, corsHeaders({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }));
  response.end(value);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 25 * 1024 * 1024) throw new Error("Request body exceeds 25 MB");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function bootstrap(project) {
  return {
    projectId: project.projectId,
    aiProjectId: project.aiProjectId,
    sessionId: project.sessionId,
    projectStatus: project.projectStatus,
    podStatus: project.podStatus,
    hasSuccessfulBuild: project.hasSuccessfulBuild,
    staticPreviewUrl: staticPreviewUrl(project),
    livePreviewUrl: project.podStatus === "ready" ? livePreviewUrl(project) : null,
    messages: project.messages,
    files: project.files,
    fileTree: fileTreePayload(project.files),
    references: project.references,
    tasks: project.tasks,
    activeRequest: project.activeRequest,
  };
}

async function handleApi(request, response, url) {
  if (request.method === "OPTIONS") {
    response.writeHead(204, corsHeaders());
    response.end();
    return true;
  }

  if (url.pathname === "/api/mock/health") {
    json(response, 200, { ok: true, baseUrl: mockBaseUrl, webSocketUrl: mockWebSocketUrl });
    return true;
  }

  if (url.pathname === "/api/mock/auth/token") {
    json(response, 200, { token: "mock-builder-token", expiresIn: 3600 });
    return true;
  }

  const ensureMatch = url.pathname.match(/^\/api\/mock\/projects\/([^/]+)\/ensure$/);
  if (ensureMatch && request.method === "POST") {
    const project = mockStore.ensureProject(decodeURIComponent(ensureMatch[1]));
    json(response, 200, bootstrap(project));
    return true;
  }

  const projectMatch = url.pathname.match(/^\/api\/mock\/projects\/([^/]+)$/);
  if (projectMatch && request.method === "GET") {
    const project = mockStore.ensureProject(decodeURIComponent(projectMatch[1]));
    json(response, 200, bootstrap(project));
    return true;
  }

  const resumeMatch = url.pathname.match(/^\/api\/mock\/project\/resume\/([^/]+)$/);
  if (resumeMatch && request.method === "GET") {
    const project = mockStore.projectByAiId(decodeURIComponent(resumeMatch[1]));
    if (!project) {
      json(response, 404, { error: "Project not found" });
      return true;
    }
    json(response, 200, {
      sessionId: project.sessionId,
      isAiActive: Boolean(project.activeRequest),
      history: project.messages,
      activeRequest: project.activeRequest,
    });
    return true;
  }

  const filesMatch = url.pathname.match(/^\/api\/mock\/projects\/([^/]+)\/files$/);
  if (filesMatch && request.method === "GET") {
    const project = mockStore.ensureProject(decodeURIComponent(filesMatch[1]));
    json(response, 200, project.files);
    return true;
  }

  const readFileMatch = url.pathname.match(/^\/api\/mock\/projects\/([^/]+)\/files\/read$/);
  if (readFileMatch && request.method === "POST") {
    const project = mockStore.ensureProject(decodeURIComponent(readFileMatch[1]));
    const body = await readJson(request);
    const file = project.files.find((candidate) => candidate.path === body.path);
    json(response, file ? 200 : 404, file || { error: "File not found" });
    return true;
  }

  const tasksMatch = url.pathname.match(/^\/api\/mock\/projects\/([^/]+)\/tasks$/);
  if (tasksMatch && request.method === "GET") {
    const project = mockStore.ensureProject(decodeURIComponent(tasksMatch[1]));
    json(response, 200, project.tasks);
    return true;
  }

  const checkpointsMatch = url.pathname.match(/^\/api\/mock\/projects\/([^/]+)\/checkpoints$/);
  if (checkpointsMatch && request.method === "GET") {
    const project = mockStore.ensureProject(decodeURIComponent(checkpointsMatch[1]));
    json(
      response,
      200,
      project.checkpoints.map(({ id, title, createdAt }) => ({ id, title, createdAt })),
    );
    return true;
  }

  const checkpointActionMatch = url.pathname.match(
    /^\/api\/mock\/projects\/([^/]+)\/checkpoints\/([^/]+)(?:\/restore)?$/,
  );
  if (checkpointActionMatch) {
    const project = mockStore.ensureProject(decodeURIComponent(checkpointActionMatch[1]));
    const checkpointId = decodeURIComponent(checkpointActionMatch[2]);
    const checkpoint = project.checkpoints.find((candidate) => candidate.id === checkpointId);

    if (request.method === "DELETE") {
      project.checkpoints = project.checkpoints.filter((candidate) => candidate.id !== checkpointId);
      mockStore.update(project);
      json(response, 200, { success: true });
      return true;
    }

    if (request.method === "POST" && url.pathname.endsWith("/restore")) {
      if (!checkpoint) {
        json(response, 404, { error: "Checkpoint not found" });
        return true;
      }
      if (hasActiveGeneration(project.sessionId)) {
        json(response, 409, { error: "Cannot restore while generation is active" });
        return true;
      }
      project.projectStatus = "restoring";
      mockStore.update(project);
      sendToSession(project.sessionId, {
        type: "project_metadata_updated",
        projectId: project.projectId,
        status: "restoring",
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      project.files = structuredClone(checkpoint.files);
      project.workingHtml = checkpoint.html;
      project.staticHtml = checkpoint.html;
      project.staticVersion += 1;
      project.hasSuccessfulBuild = true;
      project.projectStatus = "active";
      mockStore.update(project);
      sendToSession(project.sessionId, {
        type: "project_metadata_updated",
        projectId: project.projectId,
      });
      sendToSession(project.sessionId, { type: "projectfilesupdate", payload: fileTreePayload(project.files) });
      sendToSession(project.sessionId, { type: "checkpoint_restored", checkpointId });
      sendToSession(project.sessionId, {
        type: "internal_preview_updated",
        projectId: project.aiProjectId,
      });
      json(response, 200, { success: true });
      return true;
    }
  }

  if (url.pathname === "/api/mock/cancel" && request.method === "POST") {
    const body = await readJson(request);
    const project = body.sessionId
      ? mockStore.projectBySession(body.sessionId)
      : body.projectId
        ? mockStore.ensureProject(body.projectId)
        : null;
    const cancelled = project ? cancelGeneration(project.sessionId) : false;
    json(response, 200, { success: true, cancelled });
    return true;
  }

  if (url.pathname === "/api/mock/clear-memory" && request.method === "POST") {
    const body = await readJson(request);
    const project = body.projectId ? mockStore.ensureProject(body.projectId) : null;
    if (!project) {
      json(response, 400, { error: "projectId is required" });
      return true;
    }
    mockStore.clearConversation(project);
    json(response, 200, { success: true });
    return true;
  }

  if (url.pathname === "/api/mock/uploads/chat-attachments" && request.method === "POST") {
    const body = await readJson(request);
    const files = Array.isArray(body.files)
      ? body.files.map((file) => ({
          ...file,
          id: file.id || `attachment-${randomUUID()}`,
          isReference: file.isReference === true,
        }))
      : [];
    json(response, 200, { files });
    return true;
  }

  if (url.pathname === "/api/mock/events" && request.method === "GET") {
    json(response, 200, { events: mockStore.events(url.searchParams.get("sessionId")) });
    return true;
  }

  return false;
}

async function handlePreview(request, response, url) {
  if (url.pathname === "/__bump_preview_interactions.js") {
    const script = await readFile(new URL("../public/preview-interactions.js", import.meta.url));
    response.writeHead(200, corsHeaders({ "Content-Type": "application/javascript; charset=utf-8" }));
    response.end(script);
    return true;
  }
  const liveEventsMatch = url.pathname.match(/^\/mock\/live\/([^/]+)\/events$/);
  if (liveEventsMatch) {
    const projectId = decodeURIComponent(liveEventsMatch[1]);
    response.writeHead(
      200,
      corsHeaders({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      }),
    );
    response.write(`event: connected\ndata: ${JSON.stringify({ projectId })}\n\n`);
    addLiveStream(projectId, response);
    return true;
  }

  const liveMatch = url.pathname.match(/^\/mock\/live\/([^/]+)(?:\/.*)?$/);
  if (liveMatch) {
    const project = mockStore.ensureProject(decodeURIComponent(liveMatch[1]));
    if (project.podStatus !== "ready") {
      html(response, 503, "<!doctype html><title>Pod booting</title><h1>Development environment is starting…</h1>");
      return true;
    }
    if (!project.workingHtml) {
      html(response, 200, "<!doctype html><title>Ready</title><style>body{font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0}</style><h1>Ready to build</h1>");
      return true;
    }
    html(response, 200, withPreviewBridge(project.workingHtml, { projectId: project.projectId, live: true }));
    return true;
  }

  const staticMatch = url.pathname.match(/^\/mock\/gcs\/([^/]+)(?:\/.*)?$/);
  if (staticMatch) {
    const project = mockStore.ensureProject(decodeURIComponent(staticMatch[1]));
    if (url.searchParams.get("token") !== "mock-signed-token") {
      html(response, 403, "<!doctype html><title>Private preview</title><h1>A signed preview token is required.</h1>");
      return true;
    }
    if (!project.staticHtml) {
      html(response, 404, "<!doctype html><title>No build</title><h1>No successful build is available.</h1>");
      return true;
    }
    html(response, 200, withPreviewBridge(project.staticHtml, { projectId: project.projectId, live: false }));
    return true;
  }

  return false;
}

export const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || "/", mockBaseUrl);
  try {
    if (await handleApi(request, response, url)) return;
    if (await handlePreview(request, response, url)) return;
    json(response, 404, { error: "Not found", path: url.pathname });
  } catch (error) {
    console.error("[MockBuilderServer] Request failed:", error);
    json(response, 500, { error: error instanceof Error ? error.message : "Request failed" });
  }
});

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", mockBaseUrl);
  if (url.pathname !== "/builder") {
    socket.destroy();
    return;
  }

  const peer = acceptWebSocket(request, socket, head);
  if (!peer) return;
  let authenticated = false;
  let sessionId = null;
  const authTimer = setTimeout(() => {
    if (!authenticated) peer.close(1008, "Authentication timeout");
  }, 5000);

  peer.on("message", async (raw) => {
    try {
      const data = JSON.parse(raw);
      console.log(`[MockBuilderServer][${sessionId || "unregistered"}] ← ${data.type}`);

      if (data.type === "authenticate") {
        if (data.token !== "mock-builder-token") {
          sendDirect(peer, "unregistered", { type: "error", code: "INVALID_TOKEN", message: "Authentication failed" });
          peer.close(1008, "Invalid token");
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        sendDirect(peer, "unregistered", { type: "authenticated", userId: "mock-user" });
        return;
      }

      if (!authenticated) {
        sendDirect(peer, "unregistered", { type: "error", code: "AUTH_REQUIRED", message: "Not authenticated" });
        return;
      }

      if (data.type === "register") {
        const project = mockStore.projectBySession(data.sessionId);
        if (!project) {
          sendDirect(peer, data.sessionId, { type: "error", code: "SESSION_NOT_FOUND", message: "Session not found" });
          return;
        }
        sessionId = project.sessionId;
        registerPeer(sessionId, peer);
        if (project.activeRequest) {
          sendDirect(peer, sessionId, {
            type: "request_status",
            requestId: project.activeRequest.requestId,
            data: { status: project.activeRequest.status, metadata: { buildDetected: project.activeRequest.buildDetected } },
          });
          sendDirect(peer, sessionId, { type: "status_update", status: "AI working... (Preview paused)" });
        }
        void startPod(project);
        return;
      }

      if (!sessionId) {
        sendDirect(peer, "unregistered", { type: "error", code: "SESSION_NOT_REGISTERED", message: "Register a session first" });
        return;
      }

      const project = mockStore.projectBySession(sessionId);
      if (!project) return;

      if (data.type === "start_dev_server") {
        void startPod(project);
      } else if (data.type === "getprojectfiles") {
        sendDirect(peer, sessionId, { type: "projectfilesupdate", payload: fileTreePayload(project.files) });
      } else if (data.type === "generate") {
        if (data.payload?.projectId !== project.projectId || data.payload?.sessionId !== sessionId) {
          sendDirect(peer, sessionId, { type: "error", code: "OWNERSHIP_VIOLATION", message: "Project/session mismatch" });
          return;
        }
        void generate(project, data.payload);
      } else {
        sendDirect(peer, sessionId, { type: "error", code: "UNKNOWN_MESSAGE", message: `Unknown message type: ${data.type}` });
      }
    } catch (error) {
      sendDirect(peer, sessionId || "unregistered", {
        type: "error",
        code: "INVALID_MESSAGE",
        message: error instanceof Error ? error.message : "Invalid message",
      });
    }
  });

  peer.on("error", (error) => console.error("[MockBuilderServer] WebSocket error:", error));
  peer.once("close", () => clearTimeout(authTimer));
});

server.listen(config.port, config.host, () => {
  setBoundPort(server.address().port);
  console.log(`[MockBuilderServer] REST: ${mockBaseUrl}`);
  console.log(`[MockBuilderServer] WebSocket: ${mockWebSocketUrl}`);
  console.log(`[MockBuilderServer] Time scale: ${config.timeScale}`);
});

function shutdown() {
  console.log("[MockBuilderServer] Shutting down...");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
