import { readProjectConnectorIds } from "./connectors";
import type {
  BuilderBootstrap,
  BuilderClientWireMessage,
  WireRequestStatus,
} from "./protocol";
import type { BuilderPlanState, ChatAttachment, GeneratedAsset, PlanQuestion } from "../../types/builder";
import { restoreBuildAssetMessages } from "./generated-asset-messages";
import {
  authenticatedBuilderFetch,
  builderJson,
  getBuilderAccessToken,
} from "../api/authenticated-fetch";
import { decryptApiKey } from "./api-key-crypto";
import {
  buildStaticPreviewUrl,
  normalizeAttachment,
  normalizeHistory,
  normalizeRunCard,
  normalizeTasks,
} from "./wire-normalizer";
import { attachmentReferenceFilename } from "./attachment-utils";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? (value as UnknownRecord) : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function booleanValue(value: unknown): boolean {
  return value === true;
}

export function productionWebSocketUrl(): string {
  const configured = process.env.NEXT_PUBLIC_BUILDER_WS_URL;
  if (configured) return configured;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}`;
}

function referencesFromMessages(messages: ReturnType<typeof normalizeHistory>): ChatAttachment[] {
  const references = new Map<string, ChatAttachment>();
  for (const message of messages) {
    for (const file of message.files || []) {
      if ((file.type || file.mimeType || "").startsWith("image/") && file.isReference) {
        references.set(file.id, { ...file, isReference: true });
      }
    }
  }
  return [...references.values()];
}

export interface ProductionProjectState {
  projectId: string;
  aiProjectId: string;
  sessionId: string;
  projectStatus: string;
  hasSuccessfulBuild: boolean;
  description: string | null;
  name: string;
  staticPreviewUrl: string | null;
  previewVersion: number;
  planState?: BuilderPlanState;
}

const PLAN_STATUSES = new Set<BuilderPlanState["status"]>([
  "idle",
  "questions",
  "generating",
  "plan",
  "approved",
  "building",
]);

function normalizePlanningQuestion(value: unknown): PlanQuestion | null {
  const question = record(value);
  const id = stringValue(question.id);
  const label = stringValue(question.question);
  if (!id || !label || !Array.isArray(question.options)) return null;
  const options = question.options.flatMap((value) => {
    const option = record(value);
    const optionId = stringValue(option.id);
    const optionLabel = stringValue(option.label);
    if (!optionId || !optionLabel) return [];
    return [{ id: optionId, label: optionLabel, description: stringValue(option.description) }];
  });
  if (!options.length) return null;
  return { id, question: label, options, allowCustom: booleanValue(question.allowCustom) };
}

export function normalizeProductionPlanState(value: unknown): BuilderPlanState | undefined {
  const project = record(value);
  const status = stringValue(project.planningStatus) as BuilderPlanState["status"] | undefined;
  if (!status || status === "idle" || !PLAN_STATUSES.has(status)) return undefined;
  const rawAnswers = record(project.planningAnswers);
  const answers = Object.fromEntries(
    Object.entries(rawAnswers).flatMap(([key, answer]) => typeof answer === "string" ? [[key, answer]] : []),
  );
  return {
    status,
    prompt: stringValue(project.planningPrompt) || "",
    connectorIds: readProjectConnectorIds(project.planningConnectorIds),
    questions: Array.isArray(project.planningQuestions)
      ? project.planningQuestions.flatMap((question) => normalizePlanningQuestion(question) ?? [])
      : [],
    answers,
    plan: stringValue(project.planningPlan) || null,
    revision: typeof project.planningRevision === "number" ? project.planningRevision : 0,
    model: stringValue(project.planningModel),
  };
}

export interface ProductionResumeState {
  sessionId: string;
  isAiActive: boolean;
  hasSuccessfulBuild?: boolean;
  activeRequest: {
    requestId: string;
    status: WireRequestStatus;
    buildDetected: boolean;
  } | null;
}

function wireRequestStatus(value: unknown): WireRequestStatus {
  if (
    value === "initializing" ||
    value === "processing" ||
    value === "streaming" ||
    value === "completed" ||
    value === "error" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "streaming";
}

export function normalizeProductionResumeState(
  value: unknown,
  fallbackSessionId = "",
): ProductionResumeState {
  const data = record(value);
  const request = record(data.activeRequest);
  const requestId = stringValue(request.requestId);
  return {
    sessionId: stringValue(data.sessionId) || fallbackSessionId,
    isAiActive: booleanValue(data.isAiActive),
    hasSuccessfulBuild:
      typeof data.hasSuccessfulBuild === "boolean"
        ? data.hasSuccessfulBuild
        : undefined,
    activeRequest: requestId
      ? {
          requestId,
          status: wireRequestStatus(request.status),
          buildDetected: booleanValue(request.buildDetected),
        }
      : null,
  };
}

export async function checkProductionPreviewReady(projectId: string): Promise<boolean> {
  try {
    const response = await authenticatedBuilderFetch(
      `/api/projects/${encodeURIComponent(projectId)}/preview?v=${Date.now()}`,
      {
        method: "HEAD",
        cache: "no-store",
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function loadProductionProjectState(
  projectId: string,
  previewVersion = 0,
): Promise<ProductionProjectState> {
  const response = await builderJson<unknown>(`/api/projects/${encodeURIComponent(projectId)}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  const project = record(record(response).project || response);
  const aiProjectId = stringValue(project.aiProjectId) || "";
  const sessionId = stringValue(project.sessionId) || "";
  const hasSuccessfulBuild = booleanValue(project.hasSuccessfulBuild);
  const token = await getBuilderAccessToken();
  return {
    projectId: stringValue(project._id) || stringValue(project.id) || projectId,
    aiProjectId,
    sessionId,
    projectStatus: stringValue(project.status) || "active",
    hasSuccessfulBuild,
    description: stringValue(project.description) || null,
    name: stringValue(project.name) || "",
    previewVersion,
    staticPreviewUrl: hasSuccessfulBuild
      ? buildStaticPreviewUrl({
          projectId,
          previewDomain: process.env.NEXT_PUBLIC_PREVIEW_DOMAIN || "devsites.example.com",
          token,
          version: previewVersion,
        })
      : null,
    planState: normalizeProductionPlanState(project),
  };
}

export async function loadProductionBootstrap(
  projectId: string,
  previewVersion = 0,
  onProjectReady?: (project: ProductionProjectState) => void,
): Promise<BuilderBootstrap> {
  const project = await loadProductionProjectState(projectId, previewVersion);
  onProjectReady?.(project);
  const options: RequestInit = { cache: "no-store", signal: AbortSignal.timeout(20_000) };
  const tasksPromise = builderJson<unknown>(`/api/projects/${encodeURIComponent(projectId)}/tasks`, options).catch(() => null);
  let sessionId = project.sessionId;
  let history: unknown[] = [];
  let generatedAssets: GeneratedAsset[] = [];
  let runCards: BuilderBootstrap["runCards"];
  let isAiActive = false;
  let activeRequest: ProductionResumeState["activeRequest"] = null;

  if (project.aiProjectId && project.projectStatus !== "creating") {
    const resume = await builderJson<unknown>(
      `/api/project/resume/${encodeURIComponent(project.aiProjectId)}`,
      options,
    );
    const data = record(resume);
    const resumeState = normalizeProductionResumeState(data, sessionId);
    sessionId = resumeState.sessionId;
    history = Array.isArray(data.history) ? data.history : [];
    generatedAssets = Array.isArray(data.generatedAssets) ? data.generatedAssets as GeneratedAsset[] : [];
    runCards = Object.fromEntries(Object.entries(record(data.runCards)).flatMap(([requestId, value]) => {
      const card = normalizeRunCard(value);
      return card ? [[requestId, card]] : [];
    }));
    isAiActive = resumeState.isAiActive;
    activeRequest = resumeState.activeRequest;
  }

  if (!sessionId) throw new Error("The project does not have an active Builder session yet.");

  const messages = restoreBuildAssetMessages(normalizeHistory(history), generatedAssets);
  const tasksResponse = await tasksPromise;
  const tasksData = record(tasksResponse);
  const tasks = normalizeTasks(tasksData.tasks || tasksResponse);
  const resumedRequest = isAiActive
    ? activeRequest ? {
        ...activeRequest,
        buildDetected: activeRequest.buildDetected || messages.some(message =>
          message.requestId === activeRequest.requestId && message.activity?.tool === "build_project"),
      } : {
        requestId: `resuming-${sessionId}`,
        status: "streaming" as WireRequestStatus,
        buildDetected: false,
      }
    : null;

  return {
    projectId,
    aiProjectId: project.aiProjectId,
    sessionId,
    projectStatus: project.projectStatus,
    podStatus: "stopped",
    hasSuccessfulBuild: project.hasSuccessfulBuild,
    staticPreviewUrl: project.staticPreviewUrl,
    livePreviewUrl: null,
    messages,
    runCards,
    files: [],
    fileTree: [],
    references: referencesFromMessages(messages),
    tasks,
    activeRequest: resumedRequest,
    planState: project.planState,
    mode: project.planState
      ? project.planState.status === "approved" || project.planState.status === "building"
        ? "build"
        : "plan"
      : "build",
  };
}

export async function loadProductionResumeState(
  aiProjectId: string,
  fallbackSessionId = "",
): Promise<ProductionResumeState> {
  const response = await builderJson<unknown>(
    `/api/project/resume/${encodeURIComponent(aiProjectId)}?stateOnly=true`,
    { cache: "no-store", signal: AbortSignal.timeout(10_000) },
  );
  return normalizeProductionResumeState(response, fallbackSessionId);
}

function inferPodPath(file: ChatAttachment): string | undefined {
  if (file.path) return file.path;
  const filename =
    file.filename ||
    (() => {
      try {
        const url = new URL(file.url, window.location.origin);
        return decodeURIComponent(url.pathname.split("/").pop() || "");
      } catch {
        return "";
      }
    })();
  return filename ? `/app/.bumpai/attachments/${filename}` : undefined;
}

function wireAttachment(file: ChatAttachment) {
  return {
    id: file.id,
    name: file.name,
    label: file.label,
    url: file.url,
    path: inferPodPath(file),
    mimeType: file.mimeType || file.type,
    type: file.type || file.mimeType,
    filename: file.filename,
    isReference: file.isReference === true,
  };
}

export function prepareProductionPrompt(prompt: string, files: ChatAttachment[]): string {
  let prepared = prompt;
  for (const file of files) {
    const internalName = attachmentReferenceFilename(file);
    const aliases = new Set([file.name, file.label].filter((value): value is string => Boolean(value)));
    for (const alias of aliases) {
      const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      prepared = prepared.replace(
        new RegExp(`@${escapedAlias}(?=\\s|$|[.,;:!?])`, "g"),
        `[Attachment: ${internalName}]`,
      );
    }
  }
  return prepared.trim();
}

export async function prepareProductionAttachments(
  projectId: string,
  attachments: ChatAttachment[],
): Promise<{
  displayFiles: ChatAttachment[];
  wireFiles: NonNullable<Extract<BuilderClientWireMessage, { type: "generate" }>["payload"]["files"]>;
}> {
  const local = attachments.filter((file) => file.url.startsWith("data:") || file.url.startsWith("blob:"));
  const uploaded: ChatAttachment[] = [];

  if (local.length) {
    const form = new FormData();
    form.append("projectId", projectId);
    for (const attachment of local) {
      const blob = await fetch(attachment.url).then((response) => response.blob());
      form.append("files", new File([blob], attachment.name, { type: attachment.type || blob.type }));
    }
    const response = await authenticatedBuilderFetch("/api/uploads/chat-attachments", {
      method: "POST",
      body: form,
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof error?.error === "string" ? error.error : "Attachment upload failed.");
    }
    const data = record(await response.json());
    const serverFiles = Array.isArray(data.files) ? data.files : [];
    if (data.success !== true || serverFiles.length !== local.length) throw new Error("Upload incomplete. Please retry before sending.");
    serverFiles.forEach((value, index) => {
      const normalized = normalizeAttachment(value, index);
      if (!normalized.path || !normalized.filename || !normalized.url) throw new Error("The uploaded file location is missing. Please retry.");
      const source = local[index];
      uploaded.push({
        ...normalized,
        id: source?.id || normalized.id,
        label: source?.label,
        isReference: source?.isReference === true,
      });
    });
  }

  const uploadedById = new Map(uploaded.map((file) => [file.id, file]));
  const displayFiles = attachments.map((file) => (
    uploadedById.get(file.id) || file
  ));
  return {
    displayFiles,
    wireFiles: displayFiles.map(wireAttachment),
  };
}

export async function resolveProductionApiKey(selectedKeyId: string | null): Promise<string | undefined> {
  if (!selectedKeyId) return undefined;
  const response = await builderJson<unknown>(
    `/api/api-key/keys/${encodeURIComponent(selectedKeyId)}/full`,
  );
  const key = record(record(response).key);
  const encryptedKey = stringValue(key.encryptedKey);
  const serverSalt = stringValue(key.serverSalt);
  if (!encryptedKey || !serverSalt) throw new Error("The selected API key could not be loaded.");
  return decryptApiKey(encryptedKey, serverSalt);
}

export async function resolveProductionCredential(
  selectedKeyId: string | null,
): Promise<{ apiKeyId?: string; apiKey?: string }> {
  if (!selectedKeyId) return {};
  if (process.env.NEXT_PUBLIC_CREDENTIAL_BROKER_ENABLED !== "true") {
    return { apiKey: await resolveProductionApiKey(selectedKeyId) };
  }

  const migration = record(await builderJson<unknown>(
    `/api/api-key/keys/${encodeURIComponent(selectedKeyId)}/migration-material`,
  ));
  if (migration.migrationRequired !== true) {
    const credentialId = stringValue(migration.credentialId) || selectedKeyId;
    return { apiKeyId: credentialId };
  }

  const legacy = record(migration.legacy);
  const encryptedKey = stringValue(legacy.encryptedKey);
  const serverSalt = stringValue(legacy.serverSalt);
  if (!encryptedKey || !serverSalt) throw new Error("The legacy API key cannot be migrated on this browser.");
  const plaintext = await decryptApiKey(encryptedKey, serverSalt).catch(() => {
    throw new Error("Re-enter this API key because its original browser encryption key is unavailable.");
  });
  const migrated = record(await builderJson<unknown>(
    `/api/api-key/keys/${encodeURIComponent(selectedKeyId)}/migrate`,
    { method: "POST", body: JSON.stringify({ key: plaintext }) },
  ));
  const migratedKey = record(migrated.key);
  const credentialId = stringValue(migratedKey.id);
  if (!credentialId) throw new Error("The API key migration did not return a credential ID.");
  return { apiKeyId: credentialId };
}
