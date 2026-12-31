import { readConnectorRequest, readProjectConnectorIds } from "./connectors";
import type {
  BuilderActivity,
  BuilderRunCard,
  BuilderTask,
  BuilderUsageMetrics,
  BuilderVirtualFile,
  ChatAttachment,
  ChatMessage,
  FileNode,
  ProjectFile,
} from "../../types/builder";
import type { BuilderWireEnvelope } from "./protocol";
import { readProjectSecretRequest } from "./secret-request";
import { readTimelineDetail } from "./run-timeline";
/** Legacy scan notifications stay in historical storage but never clutter chat. */
export function isSecurityScanNotice(value: unknown): boolean {
  return typeof value === "string" && /^security-[a-f0-9-]{36}-(accepted|completed|failed|interrupted)$/.test(value);
}

export function securityTimelineLabel(label: string): string {
  if (label === "Fetched security scan") return "Loaded the selected security findings";
  if (label === "Managed security finding") return "Worked on a security finding";
  return label;
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? (value as UnknownRecord) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function normalizeRunCard(value: unknown): BuilderRunCard | undefined {
  const raw = record(value);
  if (typeof raw.title !== "string" || !raw.title || raw.title.length > 76 || typeof raw.savedSource !== "boolean") return;
  return { title: raw.title, savedSource: raw.savedSource,
    ...(typeof raw.revision === 'string' && /^checkpoint-\d+$/.test(raw.revision) ? { revision: raw.revision } : {}),
    ...(typeof raw.fileCount === 'number' && Number.isSafeInteger(raw.fileCount) && raw.fileCount >= 0 ? { fileCount: raw.fileCount } : {}),
  };
}

function timestamp(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return new Date(value).toISOString();
  return new Date().toISOString();
}

function attachmentId(raw: UnknownRecord, index: number): string {
  return (
    text(raw.id) ||
    text(raw.uniqueId) ||
    text(raw.filename) ||
    text(raw.path) ||
    text(raw.url) ||
    `attachment-${index}`
  );
}

export function normalizeAttachment(value: unknown, index = 0): ChatAttachment {
  const raw = record(value);
  const mimeType = text(raw.mimeType) || text(raw.type);
  return {
    id: attachmentId(raw, index),
    name: text(raw.name) || text(raw.filename) || "Attachment",
    label: text(raw.label),
    url: text(raw.url) || "",
    type: mimeType,
    mimeType,
    path: text(raw.path),
    filename: text(raw.filename),
    isReference: raw.isReference === true,
  };
}

function markInlineReferences(content: string, files: ChatAttachment[]): ChatAttachment[] {
  return files.map((file, index) => {
    let urlName = "";
    try {
      urlName = decodeURIComponent(new URL(file.url, "http://localhost").pathname.split("/").pop() || "");
    } catch {
      // Historical URLs can be partial; the other aliases still work.
    }
    const pathName = file.path?.replaceAll("\\", "/").split("/").pop();
    const aliases = [file.label || `Image ${index + 1}`, file.name, file.filename, pathName, urlName, file.id]
      .filter((value): value is string => Boolean(value))
      .sort((left, right) => right.length - left.length)
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    const inlineToken = aliases
      ? new RegExp(`\\[Attachment:\\s*(?:${aliases})\\s*\\]|@(?:${aliases})(?=\\s|$|[.,;:!?])`, "i")
      : null;
    return file.isReference || inlineToken?.test(content)
      ? { ...file, isReference: true }
      : file;
  });
}

export function normalizeBuildActivity(value: unknown, fallbackId: string): BuilderActivity {
  const raw = record(value);
  const publishing = raw.role === "publish";
  const status: BuilderActivity["status"] =
    raw.status === "completed" || raw.status === "failed" || raw.status === "cancelled" || raw.status === "pending"
      ? raw.status
      : "running";
  const labels = publishing
    ? {
        running: "Updating cloud preview",
        pending: "Updating cloud preview",
        completed: "Cloud preview updated",
        failed: "Cloud preview update failed",
        cancelled: "Cloud preview update stopped",
      }
    : {
        running: "Building the project",
        pending: "Building the project",
        completed: "Build complete",
        failed: "Build failed",
        cancelled: "Build stopped",
      };
  const parts = Array.isArray(raw.parts) ? raw.parts : [];
  return {
    id: text(raw.stepId) || text(raw.id) || fallbackId,
    label: labels[status],
    detail: parts.map((part) => text(record(part).text) || "").join("") || text(raw.content) || text(raw.label),
    status,
    tool: publishing ? "publish_internal" : "build_project",
  };
}

export function normalizeRunActivity(value: unknown): ChatMessage | undefined {
  const raw = record(value);
  const id = text(raw.stepId);
  const requestId = text(raw.requestId);
  const label = text(raw.label);
  if (!id || !requestId || !label) return;
  return {
    id, requestId, sender: "ai", kind: "activity", text: "", timestamp: timestamp(raw.timestamp),
    activity: {
      id, label, status: raw.status === "failed" ? "failed" : "completed",
      tool: raw.progress === true ? "run_progress" : "run_tool",
      timelineLabel: text(raw.timelineLabel), timelineDetail: readTimelineDetail(raw.detail),
    },
  };
}

export function normalizeHistory(history: unknown): ChatMessage[] {
  if (!Array.isArray(history)) return [];

  const messages: ChatMessage[] = [];
  let turnId = "history-start";
  let turnRequestId: string | undefined;
  history.forEach((value, historyIndex) => {
    const raw = record(value);
    if (isSecurityScanNotice(raw.stepId) || isSecurityScanNotice(raw.requestId)) return;
    const role = text(raw.role);
    if (role === "run_activity") {
      const activity = normalizeRunActivity(raw);
      if (activity) messages.push(activity);
      return;
    }
    const sender =
      role === "user" || role === "human"
        ? "user"
        : role === "assistant" || role === "model"
          ? "ai"
          : null;
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    const content =
      text(raw.content) ||
      parts.map((part) => text(record(part).text) || "").join("");
    const normalizedFiles = Array.isArray(raw.files)
      ? raw.files.map((file, index) => normalizeAttachment(file, index))
      : [];
    const files = markInlineReferences(content, normalizedFiles);
    const requestId = text(raw.requestId);
    const createdAt = timestamp(raw.timestamp);
    if (role === "connector-request" || text(raw.stepId)?.startsWith("connector-request-")) {
      try {
        const connectorRequest = readConnectorRequest(JSON.parse(content));
        if (connectorRequest) messages.push({ id: text(raw.stepId)!, sender: "ai", text: "", timestamp: createdAt, requestId, kind: "connector-request", connectorRequest });
      } catch { /* Ignore invalid historical requests. */ }
      return;
    }
    if (role === "project-secret-request" || (role === "status" && text(raw.stepId)?.startsWith("project-secret-request-"))) {
      try {
        const secretRequest = readProjectSecretRequest(JSON.parse(content));
        if (secretRequest) messages.push({
          id: text(raw.stepId) || `project-secret-request-${historyIndex}`,
          sender: "ai", text: "", timestamp: createdAt, requestId, kind: "project-secret-request", secretRequest,
        });
      } catch { /* Ignore invalid historical cards. */ }
      return;
    }
    if (role === "security" || (role === "status" && text(raw.stepId)?.startsWith("security-tool-"))) {
      messages.push({ id: text(raw.stepId) || `security-history-${historyIndex}`, sender: "ai", text: "", timestamp: createdAt, requestId, kind: "activity", activity: { id: text(raw.stepId) || `security-history-${historyIndex}`, label: securityTimelineLabel(content), status: "completed", tool: "security_review" } });
      return;
    }

    if (sender === "user") {
      turnRequestId = requestId;
      turnId = requestId || `history-turn-${historyIndex}`;
    }

    if (role === "build" || role === "publish") {
      const activityRequestId = requestId || turnRequestId;
      const messageId = `activity-${activityRequestId || turnId}-${role}`;
      const activity = normalizeBuildActivity(raw, messageId);
      const message: ChatMessage = {
        id: messageId,
        sender: "ai",
        text: "",
        timestamp: createdAt,
        requestId: activityRequestId,
        kind: "activity",
        activity,
      };
      // A build saves each phase separately. Match the live UI by keeping the
      // latest outcome for each request, including retries that later succeed.
      const index = messages.findIndex((existing) => existing.id === messageId);
      if (index === -1) messages.push(message);
      else messages[index] = message;
    }

    if (sender && (content.trim() || files.length)) {
      const stepId = text(raw.stepId);
      messages.push({
        id: text(raw.id) || stepId || `${sender}-history-${requestId || historyIndex}`,
        sender,
        text: content,
        files,
        timestamp: createdAt,
        requestId,
        authorId: text(raw.authorId),
        connectorIds: readProjectConnectorIds(raw.connectorIds),
        replayOfRequestId: text(raw.replayOfRequestId),
        replayRestricted: /^(?:plan-|protected-build-)/.test(stepId ?? '') || /^Fix \d+ selected security issues?\.$/i.test(content),
        kind: stepId?.startsWith("generation-error-") ? "error" :
          stepId?.startsWith("build-clarification-") ? "clarification" : "message",
      });
    }

    if (raw.type === "edits" && Array.isArray(raw.edits)) {
      const edits = raw.edits.flatMap((value) => {
        const edit = record(value);
        const path = text(edit.path);
        if (!path) return [];
        const rawAction = text(edit.action);
        const action = rawAction === "write" || rawAction === "create"
          ? "create"
          : rawAction === "delete"
            ? "delete"
            : "edit";
        const editTimestamp = text(edit.timestamp);
        return [{ path, action, ...(editTimestamp ? { timestamp: editTimestamp } : {}) } as const];
      });
      if (edits.length) {
        messages.push({
          id: text(raw.stepId) || `edits-history-${requestId || historyIndex}`,
          sender: "ai",
          text: "",
          timestamp: createdAt,
          requestId,
          kind: "edits",
          edits,
        });
      }
    }
  });

  return messages;
}

function normalizeFileNode(value: unknown): FileNode | null {
  const raw = record(value);
  const path = text(raw.path);
  const name = text(raw.name) || path?.split(/[\\/]/).pop();
  if (!path || !name) return null;
  const children = Array.isArray(raw.children)
    ? raw.children.flatMap((child) => {
        const normalized = normalizeFileNode(child);
        return normalized ? [normalized] : [];
      })
    : undefined;
  const rawType = text(raw.type);
  const isFolder = rawType === "directory" || rawType === "folder" || children !== undefined;
  return {
    name,
    path: path.replaceAll("\\", "/"),
    type: isFolder ? "folder" : "file",
    ...(isFolder ? { children: children || [] } : {}),
  };
}

function treeFromVirtualFiles(files: BuilderVirtualFile[]): FileNode[] {
  const roots: FileNode[] = [];
  for (const file of files) {
    const segments = file.path.replaceAll("\\", "/").split("/").filter(Boolean);
    let level = roots;
    segments.forEach((segment, index) => {
      const isFile = index === segments.length - 1;
      let node = level.find((candidate) => candidate.name === segment);
      if (!node) {
        node = {
          name: segment,
          path: segments.slice(0, index + 1).join("/"),
          type: isFile ? "file" : "folder",
          ...(isFile ? {} : { children: [] }),
        };
        level.push(node);
      }
      if (!isFile) level = node.children || (node.children = []);
    });
  }
  return roots;
}

export function normalizeFilePayload(payload: unknown): {
  fileTree: FileNode[];
  virtualFiles: BuilderVirtualFile[];
} {
  if (!Array.isArray(payload)) return { fileTree: [], virtualFiles: [] };

  const isVirtual = payload.some((value) => {
    const raw = record(value);
    return typeof raw.content === "string" || typeof raw.updatedAt === "string";
  });

  if (isVirtual) {
    const virtualFiles = payload.flatMap((value) => {
      const raw = record(value);
      const path = text(raw.path);
      if (!path) return [];
      return [{
        path: path.replaceAll("\\", "/"),
        content: text(raw.content) || "",
        language: text(raw.language),
        updatedAt: text(raw.updatedAt) || new Date().toISOString(),
      }];
    });
    return { fileTree: treeFromVirtualFiles(virtualFiles), virtualFiles };
  }

  const fileTree = payload.flatMap((value) => {
    const node = normalizeFileNode(value);
    return node ? [node] : [];
  });
  return { fileTree, virtualFiles: [] };
}

function normalizeTaskStatus(value: unknown): BuilderTask["status"] {
  if (value === "in_progress" || value === "in-progress" || value === "running") return "in_progress";
  if (value === "done" || value === "completed" || value === "success") return "done";
  if (value === "blocked" || value === "failed" || value === "error") return "blocked";
  return "todo";
}

export function normalizeTasks(value: unknown): BuilderTask[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((taskValue, index) => {
    const task = record(taskValue);
    const title = text(task.title) || text(task.name);
    if (!title) return [];
    return [{
      id: text(task.id) || text(task._id) || `task-${index}`,
      title,
      description: text(task.description),
      status: normalizeTaskStatus(task.status),
    }];
  });
}

export function normalizeUsageMetrics(value: unknown): BuilderUsageMetrics {
  const raw = record(value);
  const metrics: BuilderUsageMetrics = {};
  for (const [key, metric] of Object.entries(raw)) {
    const number = numeric(metric);
    if (number !== undefined) metrics[key] = number;
  }
  return metrics;
}

/**
 * Converts real Web-App and mock payload variants into one internal wire shape.
 * The original event is still retained in the event inspector before this runs.
 */
export function normalizeBuilderWireEvent(event: BuilderWireEnvelope): BuilderWireEnvelope {
  const normalized: BuilderWireEnvelope = { ...event };

  if (event.type === "build_status_update") normalized.type = "build_step";

  if (normalized.type === "build_step") {
    const rawStep = record(event.step);
    const label = text(rawStep.label);
    normalized.step = {
      ...rawStep,
      stepId: text(rawStep.stepId) || text(rawStep.id),
      parts:
        Array.isArray(rawStep.parts)
          ? rawStep.parts
          : label
            ? [{ text: label }]
            : [],
    };
  }

  if (event.type === "credits_updated") {
    const data = record(event.data);
    normalized.creditsBalance = numeric(event.creditsBalance) ?? numeric(data.creditsBalance);
    normalized.creditsConsumed = numeric(event.creditsConsumed) ?? numeric(data.creditsConsumed);
    normalized.creditsRemaining = numeric(event.creditsRemaining) ?? numeric(data.creditsRemaining);
  }

  if (event.type === "metrics") {
    normalized.data = {
      ...record(event.data),
      ...Object.fromEntries(
        ["inputTokens", "outputTokens", "totalTokens", "processingTime", "durationMs"]
          .map((key) => [key, numeric(event[key])])
          .filter((entry): entry is [string, number] => entry[1] !== undefined),
      ),
    };
  }

  if (event.type === "new_message") {
    const rawMessage = record(event.message);
    const content = text(rawMessage.content);
    const parts = Array.isArray(rawMessage.parts)
      ? rawMessage.parts
      : content
        ? [{ text: content }]
        : [];
    const messageText = content || parts.map((part) => text(record(part).text) || "").join("");
    const normalizedFiles = Array.isArray(rawMessage.files)
      ? rawMessage.files.map((file, index) => normalizeAttachment(file, index))
      : [];
    normalized.message = {
      ...rawMessage,
      role: text(rawMessage.role) || (rawMessage.sender === "user" ? "user" : "assistant"),
      parts,
      files: markInlineReferences(messageText, normalizedFiles),
    };
  }

  return normalized;
}

export function normalizeProjectFileResponse(path: string, value: unknown): ProjectFile | null {
  const raw = record(value);
  const content = text(raw.content);
  if (content === undefined) return null;
  return {
    path: text(raw.path) || path,
    name: text(raw.name) || path.split("/").pop() || path,
    content,
    language: text(raw.language),
  };
}

export function buildStaticPreviewUrl({
  projectId,
  previewDomain,
  token,
  version,
  previewId,
}: {
  projectId: string;
  previewDomain: string;
  token?: string | null;
  version: number;
  previewId?: string;
}): string {
  if (process.env.NEXT_PUBLIC_LOCAL_MODE === 'true') {
    const localOrigin = process.env.NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN || 'http://127.0.0.1:3102';
    const localUrl = new URL(localOrigin);
    localUrl.hostname = previewId ? `proj-${projectId}-${previewId}.bump.localhost` : `preview-${projectId}.bump.localhost`;
    localUrl.pathname = '/';
    localUrl.searchParams.set('v', String(version));
    if (token) localUrl.searchParams.set('token', token);
    return localUrl.toString();
  }
  const origin = /^https?:\/\//i.test(previewDomain)
    ? previewDomain.replace(/\/+$/, "")
    : `https://proj-${projectId}${previewId ? "-" + previewId : ""}.${previewDomain.replace(/^proj-/, "").replace(/\/+$/, "")}`;
  const base = /^https?:\/\//i.test(previewDomain)
    ? `${origin.replace(/\/+$/, "")}/`
    : `${origin}/`;
  const url = new URL(base);
  url.searchParams.set("v", String(version));
  if (token) url.searchParams.set("token", token);
  return url.toString();
}
