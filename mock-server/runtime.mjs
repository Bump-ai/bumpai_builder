import { config } from "./config.mjs";
import { mockStore } from "./store.mjs";

const sessionPeers = new Map();
const liveStreams = new Map();

export let mockBaseUrl = `http://${config.host}:${config.port}`;
export let mockWebSocketUrl = `ws://${config.host}:${config.port}/builder`;

export function setBoundPort(port) {
  mockBaseUrl = `http://${config.host}:${port}`;
  mockWebSocketUrl = `ws://${config.host}:${port}/builder`;
}

export function staticPreviewUrl(project) {
  if (!project.hasSuccessfulBuild || !project.staticHtml) return null;
  return `${mockBaseUrl}/mock/gcs/${encodeURIComponent(project.projectId)}/?v=${project.staticVersion}&token=mock-signed-token`;
}

export function livePreviewUrl(project) {
  return `${mockBaseUrl}/mock/live/${encodeURIComponent(project.projectId)}/`;
}

export function fileTreePayload(files) {
  const roots = [];
  for (const file of files) {
    const segments = String(file.path || "").replaceAll("\\", "/").split("/").filter(Boolean);
    let level = roots;
    segments.forEach((segment, index) => {
      const isFile = index === segments.length - 1;
      let node = level.find((candidate) => candidate.name === segment);
      if (!node) {
        node = {
          name: segment,
          path: segments.slice(0, index + 1).join("/"),
          type: isFile ? "file" : "directory",
          ...(isFile ? {} : { children: [] }),
        };
        level.push(node);
      }
      if (!isFile) level = node.children;
    });
  }
  return roots;
}

export function registerPeer(sessionId, peer) {
  const peers = sessionPeers.get(sessionId) || new Set();
  peers.add(peer);
  sessionPeers.set(sessionId, peers);
  peer.once("close", () => {
    peers.delete(peer);
    if (!peers.size) sessionPeers.delete(sessionId);
  });
}

export function sendDirect(peer, sessionId, event) {
  const envelope = mockStore.nextEvent(sessionId || "unregistered", event);
  console.log(`[MockBuilderServer][${sessionId || "unregistered"}][${envelope.sequence}] → ${event.type}`);
  peer.sendJson(envelope);
  return envelope;
}

export function sendToSession(sessionId, event) {
  const envelope = mockStore.nextEvent(sessionId, event);
  console.log(`[MockBuilderServer][${sessionId}][${envelope.sequence}] → ${event.type}`);
  for (const peer of sessionPeers.get(sessionId) || []) peer.sendJson(envelope);
  return envelope;
}

export function addLiveStream(projectId, response) {
  const streams = liveStreams.get(projectId) || new Set();
  streams.add(response);
  liveStreams.set(projectId, streams);
  response.on("close", () => {
    streams.delete(response);
    if (!streams.size) liveStreams.delete(projectId);
  });
}

export function notifyLiveReload(projectId, version) {
  const payload = `event: reload\ndata: ${JSON.stringify({ version, timestamp: Date.now() })}\n\n`;
  for (const response of liveStreams.get(projectId) || []) response.write(payload);
}

export function closeSessionPeers(sessionId, code = 1012, reason = "Mock disconnect") {
  for (const peer of sessionPeers.get(sessionId) || []) peer.close(code, reason);
}
