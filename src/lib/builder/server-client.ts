import { readProjectConnectorIds, readConnectorRequest } from "./connectors";
import type {
  BuilderConversationSnapshot,
  BuilderEventLogEntry,
  ChatAttachment,
  ChatMessage,
  GeneratedAsset,
  SendBuilderMessageInput,
} from "@/types";
import { normalizeBuilderRunnerStatus } from "./runner-status";
import type { BuilderClient, BuilderClientEvent, BuilderClientListener } from "./client";
import {
  isBuilderWireEnvelope,
  type BuilderBootstrap,
  type BuilderClientWireMessage,
  type BuilderWireEnvelope,
} from "./protocol";
import { emptyMockSnapshot } from "./mock-store";
import {
  buildStaticPreviewUrl,
  normalizeBuildActivity,
  normalizeBuilderWireEvent,
  normalizeFilePayload,
  normalizeRunCard,
  normalizeRunActivity,
  securityTimelineLabel,
  normalizeTasks,
  normalizeUsageMetrics,
  isSecurityScanNotice,
} from "./wire-normalizer";
import {
  loadProductionBootstrap,
  loadProductionResumeState,
  loadProductionProjectState,
  prepareProductionAttachments,
  prepareProductionPrompt,
  productionWebSocketUrl,
  resolveProductionCredential,
} from "./web-app-api";
import {
  authenticatedBuilderFetch,
  getBuilderAccessToken,
} from "../api/authenticated-fetch";
import { buildActivityForRequest, settleInactiveActivities, settleInternalPublishActivities, settleRequestActivities } from "./activity-lifecycle";
import { PLAN_INTRO_QUESTION_ID, PLAN_INTRO_SKIP, planningAcknowledgement } from "./planning-copy";
import { BuilderEventStreamDecoder } from "./http-event-stream";
import { normalizePlatformModelId } from "./platform-models";
import { readBuilderModelPreference } from "./model-preference";
import { readReasoningPreference } from "./reasoning-preference";
import { getModelAccessRequirement } from "./model-access";
import { readProjectSecretRequest } from "./secret-request";

const MOCK_HTTP_BASE = process.env.NEXT_PUBLIC_BUILDER_MOCK_URL || "http://127.0.0.1:3001";
const MOCK_WS_URL = process.env.NEXT_PUBLIC_BUILDER_WS_URL || "ws://127.0.0.1:3001/builder";
export const BUILDER_SOCKET_CONNECT_TIMEOUT_MS = 10_000;
export const MAX_PENDING_SOCKET_ATTEMPTS = 3;

const now = () => new Date().toISOString();
const id = (prefix: string) =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `${prefix}-${crypto.randomUUID()}`
    : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function uniqueReferences(current: ChatAttachment[], incoming: ChatAttachment[]): ChatAttachment[] {
  const references = new Map(current.map((file) => [file.id, file]));
  for (const file of incoming) {
    if ((file.type ?? file.mimeType ?? "").startsWith("image/") && file.isReference) {
      references.set(file.id, { ...file, isReference: true });
    }
  }
  return [...references.values()];
}

function requestIdOf(event: BuilderWireEnvelope): string | undefined {
  return typeof event.requestId === "string" ? event.requestId : undefined;
}

function preferredPreviewMode(snapshot: BuilderConversationSnapshot, allowLive = true): BuilderConversationSnapshot["previewMode"] {
  return allowLive && snapshot.podStatus === "ready" && snapshot.hasSuccessfulBuild && snapshot.livePreviewUrl
    ? "live" : snapshot.staticPreviewUrl ? "static" : "none";
}

function isInternalApprovedPlanMessage(message: Pick<ChatMessage, "sender" | "text" | "requestId">): boolean {
  // The approved plan is persisted as model context, not a user turn. Older
  // sessions may have arbitrary request IDs, so the marker is the stable
  // discriminator for bootstrap history and live socket events.
  return message.sender === "user" && message.text.includes("Approved implementation plan:");
}

function restorePlanningConversation(messages: ChatMessage[], planState: BuilderConversationSnapshot["planState"]): void {
  if (!planState) return;
  const prompt = planState.prompt.trim();
  if (!prompt) return;
  const requestId = `persisted-plan-${planState.revision}`;
  if (!messages.some((message) => message.sender === "user" && message.text.trim() === prompt)) {
    messages.push({ id: `user-${requestId}`, sender: "user", text: prompt, timestamp: now(), requestId, kind: "message" });
  }
  const promptIndex = messages.findIndex((message) => message.sender === "user" && message.text.trim() === prompt);
  if (promptIndex >= 0 && messages.slice(promptIndex + 1).some((message) => message.sender === "ai" && message.kind === "message")) return;
  const acknowledgement = planningAcknowledgement(prompt);
  if (!messages.some((message) => message.sender === "ai" && message.text.trim() === acknowledgement)) {
    const acknowledgementMessage: ChatMessage = { id: `ai-${requestId}`, sender: "ai", text: acknowledgement, timestamp: now(), requestId, kind: "message" };
    messages.splice(promptIndex >= 0 ? promptIndex + 1 : messages.length, 0, acknowledgementMessage);
  }
}

function generatedAssetMessageId(batchId: string): string {
  return `generated-assets-${batchId}`;
}

function planningAcknowledgementIndex(messages: ChatMessage[]): number {
  return messages.findIndex(
    (message) => message.sender === "ai" && message.text.trim().startsWith("I’ll help you plan "),
  );
}

function insertAfterPlanningContext(messages: ChatMessage[], message: ChatMessage, planState?: BuilderConversationSnapshot["planState"]): ChatMessage[] {
  const next = messages.filter((current) => current.id !== message.id);
  const acknowledgementIndex = planningAcknowledgementIndex(next);
  if (acknowledgementIndex >= 0) {
    next.splice(acknowledgementIndex + 1, 0, message);
    return next;
  }

  const prompt = planState?.prompt.trim();
  const promptIndex = prompt
    ? next.findIndex((current) => current.sender === "user" && current.text.trim() === prompt)
    : -1;
  const userIndex = promptIndex >= 0 ? promptIndex : next.map((current) => current.sender).lastIndexOf("user");
  next.splice(userIndex + 1, 0, message);
  return next;
}

function upsertPlanAssetMessage(
  messages: ChatMessage[],
  planState: BuilderConversationSnapshot["planState"],
  assets: GeneratedAsset[],
  batch: ChatMessage["generatedAssetBatch"],
  requestId?: string,
): ChatMessage[] {
  if (!batch?.id) return messages;

  const messageId = generatedAssetMessageId(batch.id);
  const messageIndex = messages.findIndex((message) => message.id === messageId);
  const previous = messageIndex >= 0 ? messages[messageIndex] : undefined;
  const generatedMessage: ChatMessage = {
    id: messageId,
    sender: "ai",
    text: "",
    timestamp: previous?.timestamp || now(),
    kind: "generated-assets",
    requestId: requestId || previous?.requestId,
    generatedAssets: assets,
    generatedAssetBatch: batch,
  };

  if (messageIndex >= 0) {
    const next = [...messages];
    next[messageIndex] = generatedMessage;
    return next;
  }

  // Keep the asset batch beside the planning acknowledgement instead of
  // appending it to the bottom after the user has answered the questions.
  const acknowledgementIndex = planState?.prompt
    ? messages.findIndex(
        (message) => message.sender === "ai" && message.text.trim() === planningAcknowledgement(planState.prompt),
      )
    : -1;
  const promptIndex = planState?.prompt
    ? messages.findIndex((message) => message.sender === "user" && message.text.trim() === planState.prompt.trim())
    : -1;
  const insertAt = acknowledgementIndex >= 0
    ? acknowledgementIndex + 1
    : promptIndex >= 0
      ? promptIndex + 1
      : messages.length;
  const next = [...messages];
  next.splice(insertAt, 0, generatedMessage);
  return next;
}

const pageNumberWords = "one|two|three|four|five|six|seven|eight|nine|ten";

function cleanPlanSummaryLine(line: string): string {
  return line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\s*#{1,4}\s*/, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.;]+$/, "");
}

function planPageLabel(planState: BuilderConversationSnapshot["planState"]): string {
  const source = [planState?.plan || "", ...Object.values(planState?.answers || {})].join(" ");
  const pageMatch = source.match(new RegExp(`\\b(\\d+|${pageNumberWords})\\s*(?:-\\s*)?(?:pages?|routes?)\\b`, "i"))
    || source.match(/\b(?:pages?|routes?)\s*[:=]\s*(\d+)\b/i);
  return pageMatch ? `${pageMatch[1]}-page` : "responsive";
}

function planHighlights(plan: string): string[] {
  const bullets = plan
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line))
    .map(cleanPlanSummaryLine)
    .filter((line) => line.length >= 24 && line.length <= 180)
    .filter((line) => !/^(?:confirm|implement|verify|test|build order|next steps)\b/i.test(line))
    .filter((line) => !/\b(?:background primary|surface elevation|display\s*\/\s*headers|font family|type scale|visual direction|design system|colour? system|palette|typography|design tokens?)\b/i.test(line))
    .filter((line) => !/#[0-9a-f]{3,8}\b/i.test(line));
  const headings = plan
    .split(/\r?\n/)
    .filter((line) => /^\s*#{1,3}\s+/.test(line))
    .map(cleanPlanSummaryLine)
    .filter((line) => line.length >= 8 && line.length <= 90)
    .filter((line) => !/^(?:implementation plan|goal|overview|next steps|build order|out of scope|assets?)$/i.test(line));
  return [...new Set([...bullets, ...headings])].slice(0, 3);
}

function planVisualDirection(planState: BuilderConversationSnapshot["planState"]): string | null {
  const candidates = [
    ...(planState?.plan || "").split(/\r?\n/),
    ...Object.values(planState?.answers || {}),
  ]
    .map(cleanPlanSummaryLine)
    .filter((line) => line && !/switcher/i.test(line));
  const visualLine = candidates
    .filter((line) =>
      /\b(?:palette|colour? system|visual direction|design system|accent colour?|background colour?|typography|font family|aesthetic)\b/i.test(line),
    )
    .sort((left, right) => {
      const score = (line: string) =>
        (/(?:palette|visual direction|aesthetic)/i.test(line) ? 3 : 0)
        + (/(?:design system|colour? system|typography|font family)/i.test(line) ? 2 : 0)
        + (/(?:background colour?|accent colour?)/i.test(line) ? 1 : 0);
      return score(right) - score(left);
    })[0];
  if (!visualLine) return null;
  const direction = visualLine
    .replace(/^(?:visual direction|palette|design system|colour? system|typography)\s*[:\-]\s*/i, "")
    .slice(0, 150);
  if (/vibrant-ecom palette.*typography.*dark-mode elevation/i.test(direction)) {
    return "A vibrant e-commerce palette with expressive typography and dark-mode surfaces";
  }
  return direction;
}

function planCompletionSummary(planState: BuilderConversationSnapshot["planState"]): string {
  const prompt = planState?.prompt.trim().replace(/\s+/g, " ") || "your requested idea";
  const subject = prompt
    .replace(/^(?:please\s+)?(?:create|build|make|design|develop)\s+(?:me\s+)?/i, "")
    .replace(/^an?\s+/i, "")
    .replace(/[.!?]+$/, "")
    .trim()
    .slice(0, 120) || "your requested idea";
  const pageLabel = planPageLabel(planState);
  const highlights = planHighlights(planState?.plan || "");
  const visualDirection = planVisualDirection(planState);
  const fallbackHighlights = [
    "A polished responsive experience shaped around the approved plan.",
    "The requested pages, content, and interactions are ready to review.",
    "A live preview you can refine before publishing.",
  ];
  const builtHighlights = highlights.length > 0 ? highlights : fallbackHighlights;
  const experienceLabel = pageLabel === "responsive" ? "responsive" : `${pageLabel} responsive`;

  return [
    "## Your site is live",
    "",
    `The ${subject} is ready in the live preview. I built a ${experienceLabel} experience around your idea.`,
    "",
    "### What I built",
    "",
    ...builtHighlights.map((highlight) => `- ${highlight}`),
    ...(visualDirection ? ["", `**Design direction:** ${visualDirection}`] : []),
    "",
    "Take a look around the preview — everything is ready to review. Tell me what you would like to refine next, whether that is the palette, content, or another section.",
  ].join("\n");
}

function addPlanCompletionSummary(
  messages: ChatMessage[],
  planState: BuilderConversationSnapshot["planState"],
  requestId?: string,
): ChatMessage[] {
  if (!planState?.plan) return messages;
  const summary = planCompletionSummary(planState);
  const existingSummaryIndex = messages.findIndex(
    (message) => message.sender === "ai" && message.id.startsWith("plan-summary-"),
  );
  if (existingSummaryIndex >= 0) {
    const next = [...messages];
    next[existingSummaryIndex] = { ...next[existingSummaryIndex], text: summary };
    return next;
  }
  const messageIndex = requestId
    ? messages.findIndex((message) => message.sender === "ai" && message.requestId === requestId && message.text.trim())
    : -1;
  if (messageIndex >= 0) {
    const current = messages[messageIndex];
    if (current.text.includes("## Your site is live")) return messages;
    const oldSummaryStart = current.text.search(/(?:your site is live|preview is live|\b\d+[- ]page)/i);
    const baseText = oldSummaryStart >= 0 ? current.text.slice(0, oldSummaryStart).trim() : current.text.trim();
    const next = [...messages];
    next[messageIndex] = { ...current, text: [baseText, summary].filter(Boolean).join("\n\n") };
    return next;
  }

  return [
    ...messages,
    {
      id: `plan-summary-${requestId || planState.revision}`,
      sender: "ai",
      text: summary,
      timestamp: now(),
      requestId,
      kind: "message",
    },
  ];
}

function projectStatusOf(value: unknown): BuilderConversationSnapshot["projectStatus"] {
  if (
    value === "creating" ||
    value === "active" ||
    value === "restoring" ||
    value === "archived" ||
    value === "deleted"
  ) {
    return value;
  }
  return undefined;
}

function diagnosticWireMessage(message: BuilderClientWireMessage): BuilderClientWireMessage | Record<string, unknown> {
  if (message.type === "authenticate") return { ...message, token: "[redacted]" };
  if (message.type === "generate" && message.payload.apiKey) {
    return {
      ...message,
      payload: { ...message.payload, apiKey: "[redacted]" },
    };
  }
  if (["plan_start", "plan_answers", "plan_revision", "plan_approve"].includes(message.type) && "payload" in message && (message as any).payload?.apiKey) {
    return { ...message, payload: { ...(message as any).payload, apiKey: "[redacted]" } } as any;
  }
  return message;
}

export type BuilderServerMode = "mock" | "web-app";

interface PendingBuilderGeneration {
  requestId: string;
  input: SendBuilderMessageInput;
  restartRetries?: number;
  approvedPlanBuild?: boolean;
}

export class ServerMockBuilderClient implements BuilderClient {
  private snapshot: BuilderConversationSnapshot;
  private readonly listeners = new Set<BuilderClientListener>();
  private socket: WebSocket | null = null;
  private socketConnectTimer: number | null = null;
  private httpStreamAbort: AbortController | null = null;
  private httpTransport = false;
  private httpReconnectAttempt = 0;
  private disposed = false;
  private authenticated = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private projectPollTimer: number | null = null;
  private fileRefreshTimer: number | null = null;
  private resumePollTimer: number | null = null;
  private resumePollInFlight = false;
  private lastTransportActivity = 0;
  private lastRunActivity = 0;
  private generationAbort: AbortController | null = null;
  private pendingInput: PendingBuilderGeneration | null = null;
  private submittedInput: PendingBuilderGeneration | null = null;
  private requestVersion = 0;
  private planInput: SendBuilderMessageInput | null = null;
  private readonly planBuildRequestIds = new Set<string>();
  private previewVersion = 0;
  private runnerResumeRequested = false;
  private backgroundRunnerRequested = false;
  private livePreviewRequested = false;

  private wantsLivePreview(): boolean {
    return Boolean(this.livePreviewRequested || this.snapshot.activeRequestId || this.snapshot.previewMode === "live");
  }

  private previewFor(snapshot: BuilderConversationSnapshot): BuilderConversationSnapshot["previewMode"] {
    return preferredPreviewMode(snapshot, this.wantsLivePreview());
  }
  private presenceTimer: number | null = null;
  private presenceInFlight = false;
  private readonly presenceClientId = id("builder_presence");
  private readonly onPageHide = () => { void this.updatePresence(true); };
  private readonly onPageShow = () => {
    this.checkTransportHealth();
    void this.updatePresence();
  };
  private readonly onVisible = () => { if (document.visibilityState === "visible") this.onPageShow(); };

  private checkTransportHealth() {
    if (!this.authenticated || !this.snapshot.activeRequestId || !this.lastTransportActivity ||
        Date.now() - this.lastTransportActivity < 70_000) return;
    if (this.httpTransport) this.httpStreamAbort?.abort();
    else if (this.socket) this.scheduleSocketReconnect(this.socket);
  }

  private startPresence() {
    if (this.mode !== "web-app" || this.presenceTimer !== null || this.disposed) return;
    void this.updatePresence();
    this.presenceTimer = window.setInterval(this.onPageShow, 20_000);
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("pageshow", this.onPageShow);
    document.addEventListener("visibilitychange", this.onVisible);
  }

  private async updatePresence(release = false) {
    if (!this.snapshot.sessionId || (!release && (this.disposed || this.presenceInFlight))) return;
    if (!release) this.presenceInFlight = true;
    try {
      const response = await authenticatedBuilderFetch("/api/builder/presence", {
        method: "POST", keepalive: release,
        signal: release ? undefined : AbortSignal.timeout(10_000),
        body: JSON.stringify({ projectId: this.projectId, sessionId: this.snapshot.sessionId, clientId: this.presenceClientId, release }),
      });
      if (!release && response.ok && !this.disposed) {
        const status = await response.json();
        if (status.enabled && typeof status.state === "string") {
          this.reduceWireEvent({ type: "runner_status_update", ...status });
          this.emitSnapshot();
        }
      }
    } catch { /* TTL expiry handles missing acknowledgements; never hide the saved preview. */ }
    finally { if (!release) this.presenceInFlight = false; }
  }

  constructor(
    private readonly projectId: string,
    private readonly mode: BuilderServerMode = "mock",
  ) {
    this.snapshot = {
      ...emptyMockSnapshot(projectId),
      historyLoaded: false,
      connectionStatus: "connecting",
      podStatus: "stopped",
    };
    void this.initialize();
  }

  getSnapshot(): BuilderConversationSnapshot {
    return structuredClone(this.snapshot);
  }

  subscribe(listener: BuilderClientListener): () => void {
    this.listeners.add(listener);
    listener({ type: "snapshot", snapshot: this.getSnapshot() });
    return () => this.listeners.delete(listener);
  }

  generate(input: SendBuilderMessageInput): string {
    if (this.snapshot.activeRequestId) return this.snapshot.activeRequestId;
    this.requestVersion += 1;
    this.lastRunActivity = Date.now();
    if (input.mode !== "plan") this.livePreviewRequested = true;

    const model = normalizePlatformModelId(input.model);
    input = {
      ...input,
      model,
      selectedKeyId: getModelAccessRequirement(model).requiresUserKey ? input.selectedKeyId : null,
    };

    const requestId = id("req");
    const canUseLivePreview = Boolean(
      this.wantsLivePreview() && this.snapshot.hasSuccessfulBuild &&
        this.snapshot.podStatus === "ready" &&
        this.snapshot.livePreviewUrl,
    );
    const message: ChatMessage = {
      id: `user-${requestId}`,
      sender: "user",
      text: input.prompt,
      connectorIds: input.connectorIds,
      files: input.files,
      replayOfRequestId: input.replay?.requestId,
      replayRestricted: Boolean(input.securityRepairId || input.dataSetup),
      timestamp: now(),
      requestId,
      kind: "message",
    };
    this.snapshot = {
      ...this.snapshot,
      messages: [...this.snapshot.messages, message],
      references: uniqueReferences(this.snapshot.references, input.files),
      activeRequestId: requestId,
      phase: this.snapshot.podStatus === "ready" ? "analyzing" : "preparing",
      error: null,
      buildDetected: false,
      previewMode: canUseLivePreview ? "live" : this.snapshot.previewMode,
      updatedAt: now(),
    };
    this.pendingInput = { requestId, input };
    this.snapshot = { ...this.snapshot, mode: input.mode ?? "build" };
    this.emitSnapshot();
    this.flushPendingGeneration();
    return requestId;
  }

  submitPlanAnswers(answers: Record<string, string>): void {
    if (this.snapshot.planState) {
      this.snapshot = {
        ...this.snapshot,
        phase: "analyzing",
        planState: { ...this.snapshot.planState, status: "generating", answers },
        error: null,
        updatedAt: now(),
      };
      this.emitSnapshot();
    }
    void this.sendPlanPayload("plan_answers", { answers });
  }

  revisePlan(instruction: string): void {
    void this.sendPlanPayload("plan_revision", { instruction });
  }

  approvePlan(): void {
    if (!this.snapshot.planState?.plan || this.snapshot.activeRequestId) return;
    this.requestVersion += 1;
    // Keep the approval surface in place while the server generates approved
    // assets. This makes the sequential asset events visible and prevents a
    // second approval click while the first one is being processed.
    this.snapshot = {
      ...this.snapshot,
      activeRequestId: id("plan-approval"),
      phase: "analyzing",
      error: null,
      updatedAt: now(),
    };
    this.emitSnapshot();
    void this.sendPlanPayload("plan_approve", {});
  }

  skipPlan(): void {
    if (!this.snapshot.planState || this.snapshot.activeRequestId) return;
    const requestId = id("plan-skip");
    this.snapshot = {
      ...this.snapshot,
      mode: "plan",
      activeRequestId: requestId,
      phase: "analyzing",
      error: null,
      updatedAt: now(),
    };
    this.emitSnapshot();
    void this.sendPlanPayload("plan_skip", { requestId });
  }

  private async sendPlanPayload(type: "plan_answers" | "plan_revision" | "plan_approve" | "plan_skip", extra: Record<string, unknown>) {
    const sessionId = this.snapshot.sessionId;
    if (!sessionId || !this.authenticated) return;
    try {
      if (type === "plan_skip") {
        this.sendWire({
          type,
          payload: {
            projectId: this.projectId,
            sessionId,
            requestId: typeof extra.requestId === "string" ? extra.requestId : id("plan-skip"),
          },
        });
        return;
      }
      const input = this.planInput;
      if (!input) return;
      if (type === "plan_answers" && (extra.answers as Record<string, string> | undefined)?.[PLAN_INTRO_QUESTION_ID] === PLAN_INTRO_SKIP) {
        this.sendWire({ type, payload: { projectId: this.projectId, sessionId, model: input.model, answers: { [PLAN_INTRO_QUESTION_ID]: PLAN_INTRO_SKIP } } });
        return;
      }
      const prepared = this.mode === "mock"
        ? { wireFiles: input.files, credential: {} }
        : {
            ...(await prepareProductionAttachments(this.projectId, input.files)),
            credential: await resolveProductionCredential(input.selectedKeyId),
          };
      if (type === "plan_approve") {
        const reasoningEffort = readReasoningPreference(input.model);
        this.planInput = { ...input, reasoningEffort };
        this.sendWire({ type, payload: { projectId: this.projectId, sessionId, model: input.model, reasoningEffort, prompt: input.prompt, files: prepared.wireFiles, ...prepared.credential } });
      } else {
        this.sendWire({ type, payload: { projectId: this.projectId, sessionId, model: input.model, reasoningEffort: readReasoningPreference(input.model), ...prepared.credential, ...extra } } as BuilderClientWireMessage);
      }
    } catch (error) {
      this.snapshot = {
        ...this.snapshot,
        activeRequestId: null,
        phase: "failed",
        error: error instanceof Error ? error.message : "Unable to continue planning.",
      };
      this.emitSnapshot();
    }
  }

  startPreview(): boolean {
    if (this.disposed || !this.authenticated || !this.snapshot.sessionId) return false;
    this.livePreviewRequested = true;
    if (this.snapshot.podStatus === "ready") {
      this.snapshot = { ...this.snapshot, previewMode: this.previewFor(this.snapshot) };
      this.emitSnapshot();
      return true;
    }
    this.sendWire({ type: 'start_dev_server', payload: { projectId: this.projectId, sessionId: this.snapshot.sessionId, background: false } });
    return true;
  }

  cancel(): void {
    this.requestVersion += 1;
    const sessionId = this.snapshot.sessionId;
    this.generationAbort?.abort();
    this.generationAbort = null;
    this.pendingInput = null;
    this.snapshot = {
      ...this.snapshot,
      activeRequestId: null,
      phase: "cancelled",
      buildDetected: false,
      previewMode: this.previewFor(this.snapshot),
      messages: settleRequestActivities(this.snapshot.messages, this.snapshot.activeRequestId || undefined, "cancelled"),
      updatedAt: now(),
    };
    this.emitSnapshot();
    if (!sessionId) return;
    if (this.mode === "mock") {
      void fetch(`${MOCK_HTTP_BASE}/api/mock/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
    } else {
      void authenticatedBuilderFetch("/api/cancel", {
        method: "POST",
        body: JSON.stringify({ sessionId }),
      });
    }
  }

  clearConversation(): void {
    this.requestVersion += 1;
    this.pendingInput = null;
    const clearRequest =
      this.mode === "mock"
        ? fetch(`${MOCK_HTTP_BASE}/api/mock/clear-memory`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: this.projectId }),
          })
        : authenticatedBuilderFetch("/api/clear-memory", {
            method: "POST",
            body: JSON.stringify({ projectId: this.projectId }),
          });
    void clearRequest;
    this.snapshot = {
      ...this.snapshot,
      messages: [],
      runCards: undefined,
      references: [],
      tasks: [],
      activeRequestId: null,
      phase: this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
      error: null,
      updatedAt: now(),
    };
    this.emitSnapshot();
  }

  dispose(): void {
    if (this.presenceTimer !== null) {
      window.clearInterval(this.presenceTimer);
      this.presenceTimer = null;
      window.removeEventListener("pagehide", this.onPageHide);
      window.removeEventListener("pageshow", this.onPageShow);
      document.removeEventListener("visibilitychange", this.onVisible);
      void this.updatePresence(true);
    }
    this.disposed = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.socketConnectTimer !== null) window.clearTimeout(this.socketConnectTimer);
    this.httpStreamAbort?.abort();
    if (this.projectPollTimer !== null) window.clearTimeout(this.projectPollTimer);
    if (this.fileRefreshTimer !== null) window.clearTimeout(this.fileRefreshTimer);
    if (this.resumePollTimer !== null) window.clearTimeout(this.resumePollTimer);
    this.generationAbort?.abort();
    this.socket?.close(1000, "Builder unmounted");
    this.socket = null;
    this.listeners.clear();
  }

  private async initialize() {
    try {
      let bootstrap: BuilderBootstrap;
      if (this.mode === "mock") {
        const response = await fetch(
          `${MOCK_HTTP_BASE}/api/mock/projects/${encodeURIComponent(this.projectId)}/ensure`,
          { method: "POST" },
        );
        if (!response.ok) throw new Error(`Mock server returned ${response.status}`);
        bootstrap = (await response.json()) as BuilderBootstrap;
      } else {
        bootstrap = await loadProductionBootstrap(this.projectId, this.previewVersion, (project) => {
          if (this.disposed) return;
          this.snapshot = { ...this.snapshot,
            sessionId: project.sessionId, aiProjectId: project.aiProjectId,
            hasSuccessfulBuild: project.hasSuccessfulBuild,
            staticPreviewUrl: project.staticPreviewUrl,
            previewMode: project.staticPreviewUrl ? "static" : "none",
          };
          this.emitSnapshot();
        });
      }
      this.applyBootstrap(bootstrap);
      if (this.mode === "mock") await this.loadEventHistory(bootstrap.sessionId);
      await this.connect();
      this.scheduleProjectPoll();
    } catch (error) {
      this.snapshot = {
        ...this.snapshot,
        connectionStatus: "disconnected",
        phase: "failed",
        error:
          error instanceof Error
            ? error.message
            : `Unable to connect to the ${this.mode === "mock" ? "Builder mock" : "Web-App Builder"} server.`,
      };
      this.emitSnapshot();
      if (!this.disposed) {
        this.reconnectTimer = window.setTimeout(() => void this.initialize(), 1000);
      }
    }
  }

  private restorePlanInput(planState: BuilderConversationSnapshot["planState"]): void {
    if (!planState) return;
    const prompt = planState.prompt.trim();
    if (!prompt || this.planInput?.prompt === prompt) return;
    const storedModel = typeof window !== "undefined" ? readBuilderModelPreference() : null;
    const storedKeyId = typeof window !== "undefined" ? window.localStorage.getItem("bumpai_key") : null;
    const model = normalizePlatformModelId(planState.model || storedModel);
    this.planInput = {
      prompt,
      connectorIds: planState.connectorIds,
      files: [],
      model,
      selectedKeyId: getModelAccessRequirement(model).requiresUserKey ? storedKeyId : null,
      mode: "plan",
    };
  }

  private applyBootstrap(bootstrap: BuilderBootstrap) {
    const pending = this.pendingInput;
    const messages: ChatMessage[] = bootstrap.messages
      .filter((message) => !isInternalApprovedPlanMessage(message))
      .map((message) => ({
      ...message,
      kind: message.kind ?? "message",
      isStreaming: false,
      }));
    restorePlanningConversation(messages, bootstrap.planState);
    if (bootstrap.planState?.assetBatch) {
      const batch = bootstrap.planState.assetBatch;
      const restored = upsertPlanAssetMessage(
        messages,
        bootstrap.planState,
        bootstrap.planState.generatedAssets || [],
        {
          id: batch.id,
          status: batch.status,
          total: batch.total,
          completed: batch.completed,
          ...(batch.error ? { error: batch.error } : {}),
        },
      );
      messages.splice(0, messages.length, ...restored);
    }
    if (bootstrap.hasSuccessfulBuild && bootstrap.planState?.status === "approved") {
      const restoredSummary = addPlanCompletionSummary(messages, bootstrap.planState);
      messages.splice(0, messages.length, ...restoredSummary);
    }
    this.restorePlanInput(bootstrap.planState);
    if (pending) {
      const optimisticMessage = this.snapshot.messages.find(
        (message) => message.sender === "user" && message.requestId === pending.requestId,
      );
      const alreadyHydrated = messages.some(
        (message) => message.sender === "user" && message.requestId === pending.requestId,
      );
      if (optimisticMessage && !alreadyHydrated) messages.push(optimisticMessage);
    }
    for (const current of this.snapshot.messages) {
      if (!current.requestId) continue;
      const match = messages.findIndex(
        (message) =>
          message.requestId === current.requestId &&
          message.sender === current.sender &&
          message.kind === current.kind &&
          ((message.kind !== "generated-assets" && message.kind !== "project-secret-request" && message.kind !== "connector-request") || message.id === current.id) &&
          (message.kind !== "activity" || (current.activity?.tool?.startsWith("run_")
            ? message.id === current.id : message.activity?.tool === current.activity?.tool)),
      );
      if (match === -1) {
        messages.push({ ...current, isStreaming: false });
      } else if (current.text.length > messages[match].text.length) {
        messages[match] = { ...current, isStreaming: false };
      }
    }

    const activeRequestId = bootstrap.activeRequest?.requestId ?? pending?.requestId;
    if (activeRequestId && (!this.lastRunActivity || activeRequestId !== this.snapshot.activeRequestId)) this.lastRunActivity = Date.now();
    const recoveredCompletion = this.mode === "web-app" && this.snapshot.sessionId === bootstrap.sessionId &&
      Boolean(this.snapshot.activeRequestId) && !activeRequestId;
    if (activeRequestId) this.livePreviewRequested = true;
    const settledMessages = settleInactiveActivities(messages, activeRequestId);
    // Production bootstrap hydrates history, not runner state: its stopped/null
    // placeholders are not evidence that the connected runner has shut down.
    // Runtime events remain authoritative for this session, including a drain.
    const preserveRuntime = this.mode === "web-app" && this.snapshot.sessionId === bootstrap.sessionId;
    const podStatus = preserveRuntime ? this.snapshot.podStatus : bootstrap.podStatus;
    const livePreviewUrl = preserveRuntime ? this.snapshot.livePreviewUrl : bootstrap.livePreviewUrl;
    this.snapshot = {
      ...this.snapshot,
      sessionId: bootstrap.sessionId,
      aiProjectId: bootstrap.aiProjectId,
      projectStatus: projectStatusOf(bootstrap.projectStatus) ?? "active",
      podStatus,
      hasSuccessfulBuild: bootstrap.hasSuccessfulBuild,
      staticPreviewUrl: bootstrap.staticPreviewUrl,
      livePreviewUrl,
      previewMode: this.previewFor({ ...this.snapshot, podStatus, livePreviewUrl,
        hasSuccessfulBuild: bootstrap.hasSuccessfulBuild, staticPreviewUrl: bootstrap.staticPreviewUrl }),
      messages: settledMessages,
      runCards: {
        ...Object.fromEntries(settledMessages.flatMap(message => {
          const id = message.requestId;
          const card = id && this.snapshot.runCards && Object.hasOwn(this.snapshot.runCards, id) ? this.snapshot.runCards[id] : undefined;
          return id && card ? [[id, card]] : [];
        })),
        ...Object.fromEntries(Object.entries(bootstrap.runCards ?? {}).map(([id, card]) => {
          const current = this.snapshot.runCards?.[id];
          return [id, current?.revision && card.revision && current.revision > card.revision ? current : card];
        })),
      },
      historyLoaded: true,
      files: preserveRuntime ? this.snapshot.files : bootstrap.files,
      fileTree: preserveRuntime ? this.snapshot.fileTree : bootstrap.fileTree || [],
      ...(recoveredCompletion ? { creditsBalance: null, creditsConsumed: null } : {}),
      fileTreeVersion: this.snapshot.fileTreeVersion || 0,
      references: uniqueReferences(bootstrap.references, pending?.input.files ?? []),
      tasks: bootstrap.tasks,
      mode: bootstrap.mode || this.snapshot.mode || "build",
      planState: bootstrap.planState || this.snapshot.planState,
      activeRequestId: activeRequestId ?? null,
      buildDetected: bootstrap.activeRequest?.buildDetected ?? false,
      phase: bootstrap.activeRequest
        ? settledMessages.some(message => message.requestId === activeRequestId && message.activity?.repairing)
          ? "fixing"
          : "generating"
        : pending
          ? bootstrap.podStatus === "ready"
            ? "analyzing"
            : "preparing"
          : bootstrap.hasSuccessfulBuild
            ? "ready"
            : "idle",
      updatedAt: now(),
    };
    if (bootstrap.staticPreviewUrl) {
      try {
        this.previewVersion = Number(new URL(bootstrap.staticPreviewUrl).searchParams.get("v") || 0);
      } catch {
        // A non-standard preview URL still works; versioning resumes from zero.
      }
    }
    this.emitSnapshot();
    if (recoveredCompletion && typeof window !== "undefined") window.dispatchEvent?.(new window.Event("refreshWorkspaces"));
    this.scheduleResumePoll();
  }

  private scheduleResumePoll() {
    if (this.resumePollTimer !== null) {
      window.clearTimeout(this.resumePollTimer);
      this.resumePollTimer = null;
    }
    if (
      this.mode !== "web-app" ||
      this.disposed || this.resumePollInFlight ||
      !this.snapshot.activeRequestId ||
      !this.snapshot.aiProjectId ||
      !this.snapshot.sessionId
    ) {
      return;
    }
    this.resumePollTimer = window.setTimeout(() => void this.pollResumeState(), 3000);
  }

  private async pollResumeState() {
    this.resumePollTimer = null;
    const aiProjectId = this.snapshot.aiProjectId;
    const sessionId = this.snapshot.sessionId;
    const requestVersion = this.requestVersion;
    if (
      this.mode !== "web-app" ||
      this.disposed || this.resumePollInFlight ||
      !this.snapshot.activeRequestId ||
      !aiProjectId ||
      !sessionId
    ) {
      return;
    }

    this.resumePollInFlight = true;
    const watchedRequest = this.snapshot.activeRequestId;
    try {
      const resume = await loadProductionResumeState(aiProjectId, sessionId);
      if (this.disposed || this.snapshot.sessionId !== sessionId) return;
      if (this.requestVersion !== requestVersion || this.snapshot.activeRequestId !== watchedRequest) return;

      const lastActivity = this.lastRunActivity;
      const recoverHistory = lastActivity > 0 && Date.now() - lastActivity >= 45_000;
      if (resume.isAiActive && !recoverHistory) {
        const activeRequest = resume.activeRequest;
        const buildDetected = activeRequest?.buildDetected === true ||
          ((!activeRequest || activeRequest.requestId === this.snapshot.activeRequestId) && this.snapshot.buildDetected);
        this.snapshot = {
          ...this.snapshot,
          activeRequestId:
            activeRequest?.requestId ||
            this.snapshot.activeRequestId ||
            `resuming-${sessionId}`,
          buildDetected,
          hasSuccessfulBuild:
            resume.hasSuccessfulBuild ?? this.snapshot.hasSuccessfulBuild,
          phase:
            this.snapshot.phase === "building" ||
            this.snapshot.phase === "fixing" ||
            this.snapshot.phase === "preparing"
              ? this.snapshot.phase
              : "generating",
          error: null,
          updatedAt: now(),
        };
        this.emitSnapshot();
        return;
      }

      // Recover saved steps during a quiet stream as well as missed completions.
      // An owner tab can retain an open socket after it stops receiving events.
      const bootstrap = await loadProductionBootstrap(this.projectId, this.previewVersion);
      if (this.disposed || this.snapshot.sessionId !== sessionId) return;
      if (this.requestVersion !== requestVersion || this.snapshot.activeRequestId !== watchedRequest ||
          (resume.isAiActive && this.lastRunActivity !== lastActivity)) return;
      this.lastRunActivity = Date.now();
      this.applyBootstrap(bootstrap);
      if (!resume.isAiActive && this.authenticated && this.snapshot.sessionId && this.snapshot.activeRequestId) {
        this.sendWire({
          type: "start_dev_server",
          payload: { projectId: this.projectId, sessionId: this.snapshot.sessionId },
        });
      }
    } catch {
      // A temporary API or Redis issue must not convert a running generation
      // into a failure. Keep the active overlay and retry the lightweight check.
    } finally {
      this.resumePollInFlight = false;
      this.scheduleResumePoll();
    }
  }

  private scheduleProjectPoll() {
    if (this.disposed || this.snapshot.projectStatus !== "creating") return;
    if (this.projectPollTimer !== null) window.clearTimeout(this.projectPollTimer);
    this.projectPollTimer = window.setTimeout(async () => {
      this.projectPollTimer = null;
      await this.refreshProjectMetadata();
      this.scheduleProjectPoll();
    }, 2000);
  }

  private async loadEventHistory(sessionId: string) {
    try {
      const response = await fetch(`${MOCK_HTTP_BASE}/api/mock/events?sessionId=${encodeURIComponent(sessionId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { events?: BuilderWireEnvelope[] };
      const history: BuilderEventLogEntry[] = (data.events || []).slice(-300).map((event) => ({
        id: id("event"),
        sequence: typeof event.sequence === "number" ? event.sequence : undefined,
        timestamp:
          typeof event.timestamp === "number"
            ? new Date(event.timestamp).toISOString()
            : typeof event.timestamp === "string"
              ? event.timestamp
              : now(),
        direction: "server",
        type: event.type,
        requestId: typeof event.requestId === "string" ? event.requestId : undefined,
        sessionId,
        payload: event,
      }));
      this.snapshot = { ...this.snapshot, eventLog: history };
      this.emitSnapshot();
    } catch {
      // Event history is diagnostic-only and must never block Builder startup.
    }
  }

  private async connect() {
    if (this.disposed || !this.snapshot.sessionId) return;
    if (this.reconnectAttempt > 0) {
      const version = this.requestVersion;
      try {
        if (this.mode === "mock") {
          const response = await fetch(
            `${MOCK_HTTP_BASE}/api/mock/projects/${encodeURIComponent(this.projectId)}`,
          );
          if (response.ok) this.applyBootstrap((await response.json()) as BuilderBootstrap);
        } else {
          const bootstrap = await loadProductionBootstrap(this.projectId, this.previewVersion);
          if (!this.disposed && version === this.requestVersion) this.applyBootstrap(bootstrap);
        }
      } catch {
        // The socket reconnect loop remains the source of truth for recovery.
      }
    }
    if (this.disposed) return;
    this.snapshot = {
      ...this.snapshot,
      connectionStatus: this.reconnectAttempt ? "reconnecting" : "connecting",
    };
    this.emitSnapshot();

    const socket = new WebSocket(this.mode === "mock" ? MOCK_WS_URL : productionWebSocketUrl());
    this.socket = socket;
    this.armSocketConnectTimeout(socket);

    socket.onopen = async () => {
      if (this.disposed || this.socket !== socket) return;
      this.armSocketConnectTimeout(socket);
      this.snapshot = { ...this.snapshot, connectionStatus: "authenticating" };
      this.emitSnapshot();
      try {
        const token =
          this.mode === "mock"
            ? await fetch(`${MOCK_HTTP_BASE}/api/mock/auth/token`)
                .then((response) => response.json() as Promise<{ token: string }>)
                .then((data) => data.token)
            : await getBuilderAccessToken();
        if (this.disposed || this.socket !== socket) return;
        this.sendWire({ type: "authenticate", token });
      } catch (error) {
        if (this.disposed || this.socket !== socket) return;
        this.snapshot = {
          ...this.snapshot,
          connectionStatus: "disconnected",
          error: error instanceof Error ? error.message : "Authentication failed.",
        };
        this.emitSnapshot();
      }
    };

    socket.onmessage = (message) => {
      if (this.disposed || this.socket !== socket) return;
      this.lastTransportActivity = Date.now();
      void this.receiveWireEvent(String(message.data));
    };

    socket.onclose = () => {
      if (this.disposed || this.socket !== socket) return;
      this.scheduleSocketReconnect(socket);
    };

    socket.onerror = () => {
      if (this.disposed || this.socket !== socket) return;
      this.scheduleSocketReconnect(socket);
    };
  }

  private async receiveWireEvent(raw: string) {
    try {
      const rawEvent = JSON.parse(raw) as unknown;
      if (!isBuilderWireEnvelope(rawEvent)) return;
      if (rawEvent.type === "builder_heartbeat") return;
      if (rawEvent.requestId && rawEvent.requestId === this.snapshot.activeRequestId) this.lastRunActivity = Date.now();
      this.log("server", rawEvent.type, rawEvent);
      console.log(
        `[BuilderSocket][${this.snapshot.sessionId ?? "unregistered"}][${rawEvent.sequence ?? "-"}] ← ${rawEvent.type}`,
        rawEvent,
      );
      const event = await this.prepareWireEvent(rawEvent);
      if (this.disposed) return;
      this.reduceWireEvent(event);
      this.handleWireSideEffects(event);
    } catch (error) {
      console.error("[BuilderSocket] Failed to parse event", error);
    }
  }

  private armSocketConnectTimeout(socket: WebSocket) {
    if (this.socketConnectTimer !== null) window.clearTimeout(this.socketConnectTimer);
    this.socketConnectTimer = window.setTimeout(() => {
      this.socketConnectTimer = null;
      if (this.disposed || this.socket !== socket || this.authenticated) return;
      this.scheduleSocketReconnect(socket);
    }, BUILDER_SOCKET_CONNECT_TIMEOUT_MS);
  }

  private scheduleSocketReconnect(socket: WebSocket) {
    if (this.disposed || this.socket !== socket) return;
    if (this.socketConnectTimer !== null) {
      window.clearTimeout(this.socketConnectTimer);
      this.socketConnectTimer = null;
    }
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Replacing a stuck browser handshake does not depend on close succeeding.
    }
    this.socket = null;
    this.authenticated = false;

    const attempts = this.reconnectAttempt + 1;
    if (this.mode === "web-app" && attempts >= MAX_PENDING_SOCKET_ATTEMPTS) {
      this.reconnectAttempt = attempts;
      this.snapshot = { ...this.snapshot, connectionStatus: "reconnecting" };
      this.emitSnapshot();
      void this.connectHttpFallback();
      return;
    }
    const pendingTimedOut = Boolean(this.pendingInput && attempts >= MAX_PENDING_SOCKET_ATTEMPTS);
    if (pendingTimedOut) this.pendingInput = null;
    this.snapshot = {
      ...this.snapshot,
      connectionStatus: "reconnecting",
      activeRequestId: pendingTimedOut ? null : this.snapshot.activeRequestId,
      phase: pendingTimedOut ? "failed" : this.snapshot.phase,
      // Keep an existing generation failure visible. If an unsent request
      // cannot establish transport after bounded retries, stop its spinner and
      // tell the creator that it is safe to retry.
      error: pendingTimedOut
        ? "Bump could not connect to the Builder. Your request was not started, so it is safe to retry."
        : this.snapshot.phase === "failed" ? this.snapshot.error : null,
    };
    this.emitSnapshot();
    const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 10000);
    this.reconnectAttempt = attempts;
    this.reconnectTimer = window.setTimeout(() => void this.connect(), delay);
  }

  private async connectHttpFallback() {
    const sessionId = this.snapshot.sessionId;
    if (this.disposed || !sessionId) return;
    const controller = new AbortController();
    this.httpStreamAbort = controller;
    this.httpTransport = true;
    this.authenticated = false;
    this.snapshot = { ...this.snapshot, connectionStatus: "reconnecting" };
    this.emitSnapshot();

    const timeout = window.setTimeout(() => controller.abort(), BUILDER_SOCKET_CONNECT_TIMEOUT_MS);
    try {
      const response = await authenticatedBuilderFetch(
        `/api/builder/events/${encodeURIComponent(sessionId)}`,
        { headers: { Accept: "text/event-stream" }, signal: controller.signal, cache: "no-store" },
      );
      if (!response.ok || !response.body) throw new Error(`Builder event stream returned ${response.status}.`);
      window.clearTimeout(timeout);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const events = new BuilderEventStreamDecoder();
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        this.lastTransportActivity = Date.now();
        for (const data of events.push(decoder.decode(value, { stream: true }))) {
          if (this.httpStreamAbort !== controller) break;
          this.receiveWireEvent(data);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) console.warn("[BuilderSocket] HTTP fallback disconnected", error);
    } finally {
      window.clearTimeout(timeout);
      if (!this.disposed && this.httpStreamAbort === controller) {
        this.httpStreamAbort = null;
        this.authenticated = false;
        this.httpReconnectAttempt += 1;
        const pendingTimedOut = Boolean(this.pendingInput && this.httpReconnectAttempt >= MAX_PENDING_SOCKET_ATTEMPTS);
        if (pendingTimedOut) this.pendingInput = null;
        this.snapshot = {
          ...this.snapshot,
          connectionStatus: "reconnecting",
          activeRequestId: pendingTimedOut ? null : this.snapshot.activeRequestId,
          phase: pendingTimedOut ? "failed" : this.snapshot.phase,
          error: pendingTimedOut
            ? "Bump could not connect to the Builder. Your request was not started, so it is safe to retry."
            : this.snapshot.error,
        };
        this.emitSnapshot();
        const delay = Math.min(1000 * 2 ** Math.min(this.httpReconnectAttempt, 4), 10000);
        this.reconnectTimer = window.setTimeout(() => void this.connectHttpFallback(), delay);
      }
    }
  }

  private sendWire(message: BuilderClientWireMessage) {
    if (this.httpTransport) {
      if (!this.authenticated || !this.snapshot.sessionId) return;
      const diagnostic = diagnosticWireMessage(message);
      const payload = "payload" in message ? message.payload as Record<string, unknown> : null;
      this.log("client", message.type, diagnostic);
      void authenticatedBuilderFetch("/api/builder/command", {
        method: "POST",
        body: JSON.stringify({ sessionId: this.snapshot.sessionId, message }),
      }).then((response) => {
        if (!response.ok) throw new Error(`Builder command returned ${response.status}.`);
      }).catch((error) => {
        this.receiveWireEvent(JSON.stringify({
          type: "error",
          requestId: typeof payload?.requestId === "string" ? payload.requestId : undefined,
          message: error instanceof Error ? error.message : "Builder command failed.",
        }));
      });
      return;
    }
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const diagnostic = diagnosticWireMessage(message);
    this.log("client", message.type, diagnostic);
    console.log(`[BuilderSocket][${this.snapshot.sessionId ?? "unregistered"}] → ${message.type}`, diagnostic);
    this.socket.send(JSON.stringify(message));
  }

  private async flushPendingGeneration() {
    const pending = this.pendingInput;
    const sessionId = this.snapshot.sessionId;
    if (!pending || !sessionId || !this.authenticated) return;

    // Planning is deliberately runner-free. Send it as soon as the authenticated
    // transport is ready; only approval enters Build mode.
    if ((pending.input.mode ?? "build") === "plan") {
      this.pendingInput = null;
      this.planInput = pending.input;
      try {
        const prepared = this.mode === "mock"
          ? { wireFiles: pending.input.files, displayFiles: pending.input.files, credential: {} }
          : {
              ...(await prepareProductionAttachments(this.projectId, pending.input.files)),
              credential: await resolveProductionCredential(pending.input.selectedKeyId),
            };
        if (prepared.displayFiles !== pending.input.files) this.replaceRequestAttachments(pending.requestId, prepared.displayFiles);
        this.sendWire({
          type: "plan_start",
          payload: {
            requestId: pending.requestId,
            prompt: pending.input.prompt,
            connectorIds: pending.input.connectorIds,
            sessionId,
            projectId: this.projectId,
            files: prepared.wireFiles,
            model: pending.input.model,
            reasoningEffort: pending.input.reasoningEffort,
            ...prepared.credential,
          },
        });
      } catch (error) {
        this.snapshot = { ...this.snapshot, activeRequestId: null, phase: "failed", error: error instanceof Error ? error.message : "Unable to start planning." };
        this.emitSnapshot();
      }
      return;
    }

    if (this.snapshot.podStatus !== "ready") {
      this.sendWire({ type: "start_dev_server", payload: { projectId: this.projectId, sessionId } });
      return;
    }

    this.submittedInput = pending;
    this.pendingInput = null;
    this.generationAbort?.abort();
    const controller = new AbortController();
    this.generationAbort = controller;
    try {
      const prepared =
        this.mode === "mock"
          ? {
              displayFiles: pending.input.files,
              wireFiles: pending.input.files,
              credential: {},
            }
          : {
              ...(await prepareProductionAttachments(this.projectId, pending.input.files)),
              credential: await resolveProductionCredential(pending.input.selectedKeyId),
            };
      if (controller.signal.aborted || this.disposed) return;

      if (prepared.displayFiles !== pending.input.files) {
        this.replaceRequestAttachments(pending.requestId, prepared.displayFiles);
      }
      pending.approvedPlanBuild ||= this.planBuildRequestIds.has(pending.requestId);
      this.sendWire({
        type: "generate",
        payload: {
          requestId: pending.requestId,
          prompt:
            this.mode === "mock"
              ? pending.input.prompt
              : prepareProductionPrompt(pending.input.prompt, prepared.displayFiles),
          sessionId,
          projectId: this.projectId,
          files: prepared.wireFiles,
          model: pending.input.model,
          reasoningEffort: pending.input.reasoningEffort,
          ...(this.mode === "mock"
            ? { selectedKeyId: pending.input.selectedKeyId }
            : prepared.credential),
          ...(pending.approvedPlanBuild ? { approvedPlanBuild: true } : {}),
          connectorIds: pending.input.connectorIds,
          ...(pending.input.dataSetup ? { dataSetup: pending.input.dataSetup } : {}),
          ...(pending.input.securityRepairId ? { securityRepairId: pending.input.securityRepairId } : {}),
          ...(pending.input.replay ? { replay: pending.input.replay } : {}),
        },
      });
      this.planBuildRequestIds.delete(pending.requestId);
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : "Unable to prepare the Builder request.";
      this.snapshot = {
        ...this.snapshot,
        activeRequestId: null,
        phase: this.snapshot.hasSuccessfulBuild ? "ready" : "failed",
        error: this.snapshot.hasSuccessfulBuild ? null : message,
        messages: [
          ...this.snapshot.messages,
          {
            id: id("error"),
            sender: "ai",
            text: message,
            timestamp: now(),
            requestId: pending.requestId,
            kind: "error",
          },
        ],
      };
      this.emitSnapshot();
    } finally {
      if (this.generationAbort === controller) this.generationAbort = null;
    }
  }

  private replaceRequestAttachments(requestId: string, files: ChatAttachment[]) {
    this.snapshot = {
      ...this.snapshot,
      messages: this.snapshot.messages.map((message) =>
        message.sender === "user" && message.requestId === requestId
          ? { ...message, files }
          : message,
      ),
      references: uniqueReferences(
        this.snapshot.references.filter((reference) =>
          !files.some((file) => file.id === reference.id),
        ),
        files,
      ),
    };
    this.emitSnapshot();
  }

  private async prepareWireEvent(rawEvent: BuilderWireEnvelope): Promise<BuilderWireEnvelope> {
    const event = normalizeBuilderWireEvent(rawEvent);
    if (event.type !== "internal_preview_updated") return event;

    const rawVersion = typeof event.version === "number" ? event.version : undefined;
    const success = event.success !== false;
    if (rawVersion !== undefined) this.previewVersion = rawVersion;
    else if (success) this.previewVersion += 1;

    if (typeof event.url !== "string") {
      if (success) event.url = await this.staticPreviewUrl(this.previewVersion);
      else if (this.snapshot.staticPreviewUrl) event.url = this.snapshot.staticPreviewUrl;
    }
    if (typeof event.success !== "boolean") event.success = true;
    event.version = this.previewVersion;
    return event;
  }

  private async staticPreviewUrl(version: number): Promise<string> {
    if (this.mode === "mock") {
      const url = new URL(`/mock/gcs/${encodeURIComponent(this.projectId)}/`, MOCK_HTTP_BASE);
      url.searchParams.set("v", String(version));
      url.searchParams.set("token", "mock-signed-token");
      return url.toString();
    }
    return buildStaticPreviewUrl({
      projectId: this.projectId,
      previewDomain: process.env.NEXT_PUBLIC_PREVIEW_DOMAIN || "devsites.example.com",
      token: await getBuilderAccessToken(),
      version,
    });
  }

  private handleWireSideEffects(event: BuilderWireEnvelope) {
    // Bootstrap already watches resumed work. Newly admitted work also needs
    // that independent watcher: WS/SSE can disappear before its terminal event.
    if (this.resumePollTimer === null && this.snapshot.activeRequestId &&
        !this.pendingInput && !this.generationAbort &&
        ["status_update", "request_status", "build_step", "stream_chunk", "ui_edit_update"].includes(event.type)) {
      this.scheduleResumePoll();
    }
    if (event.type === "project_metadata_updated") void this.refreshProjectMetadata();
    if (event.type === 'agent_project_published') window.dispatchEvent(new CustomEvent('bump:agent-project-published', { detail: this.projectId }));
    if (
      event.type === "project_file_changed" ||
      event.type === "internal_preview_updated" ||
      event.type === "checkpoint_restored"
    ) {
      this.scheduleFileTreeRefresh();
    }
    if (event.type === "build_step") {
      const step = event.step as { status?: unknown } | undefined;
      if (step?.status === "completed") this.scheduleFileTreeRefresh();
    }
    if (event.type === "credits_updated" && typeof window !== "undefined") {
      window.dispatchEvent(new Event("refreshWorkspaces"));
    }
    if (event.type === "error") this.handleNavigationError(event);
  }

  private scheduleFileTreeRefresh() {
    if (this.fileRefreshTimer !== null) window.clearTimeout(this.fileRefreshTimer);
    this.fileRefreshTimer = window.setTimeout(() => {
      this.fileRefreshTimer = null;
      this.sendWire({ type: "getprojectfiles" });
    }, 650);
  }

  private async refreshProjectMetadata() {
    try {
      const previousStatus = this.snapshot.projectStatus;
      if (this.mode === "mock") {
        const response = await fetch(
          `${MOCK_HTTP_BASE}/api/mock/projects/${encodeURIComponent(this.projectId)}`,
        );
        if (!response.ok) return;
        const project = (await response.json()) as BuilderBootstrap;
        this.snapshot = {
          ...this.snapshot,
          projectStatus: projectStatusOf(project.projectStatus) ?? this.snapshot.projectStatus,
          hasSuccessfulBuild: project.hasSuccessfulBuild,
          staticPreviewUrl: project.staticPreviewUrl || this.snapshot.staticPreviewUrl,
        };
      } else {
        const project = await loadProductionProjectState(this.projectId, this.previewVersion);
        this.snapshot = {
          ...this.snapshot,
          aiProjectId: project.aiProjectId || this.snapshot.aiProjectId,
          projectName: project.name || this.snapshot.projectName,
          sessionId: project.sessionId || this.snapshot.sessionId,
          projectStatus: projectStatusOf(project.projectStatus) ?? this.snapshot.projectStatus,
          hasSuccessfulBuild: project.hasSuccessfulBuild,
          staticPreviewUrl: project.staticPreviewUrl || this.snapshot.staticPreviewUrl,
        };
      }
      if (this.snapshot.projectStatus !== "creating" && this.projectPollTimer !== null) {
        window.clearTimeout(this.projectPollTimer);
        this.projectPollTimer = null;
      }
      this.snapshot = { ...this.snapshot, updatedAt: now() };
      this.emitSnapshot();
      if (
        previousStatus === "creating" &&
        this.snapshot.projectStatus === "active" &&
        this.snapshot.activeRequestId &&
        this.snapshot.sessionId
      ) {
        this.sendWire({
          type: "start_dev_server",
          payload: { projectId: this.projectId, sessionId: this.snapshot.sessionId },
        });
      }
    } catch {
      // Socket state remains authoritative while a metadata refresh is retried.
    }
  }

  private handleNavigationError(event: BuilderWireEnvelope) {
    if (typeof window === "undefined" || typeof event.code !== "string") return;
    if (event.code === "AUTH_REQUIRED" || event.code === "INVALID_TOKEN") {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    } else if (
      event.code === "OWNERSHIP_VIOLATION" ||
      event.code === "SESSION_NOT_FOUND" ||
      event.code === "PROJECT_DELETED"
    ) {
      window.location.assign("/projects");
    }
  }

  private reduceWireEvent(event: BuilderWireEnvelope) {
    const requestId = requestIdOf(event);

    switch (event.type) {
      case "authenticated": {
        if (this.socketConnectTimer !== null) {
          window.clearTimeout(this.socketConnectTimer);
          this.socketConnectTimer = null;
        }
        this.authenticated = true;
        this.reconnectAttempt = 0;
        if (this.httpTransport) this.httpReconnectAttempt = 0;
        this.snapshot = {
          ...this.snapshot,
          connectionStatus: "connected",
          error: this.snapshot.phase === "failed" ? this.snapshot.error : null,
        };
        if (this.snapshot.sessionId && !this.httpTransport) this.sendWire({ type: "register", sessionId: this.snapshot.sessionId });
        this.startPresence();
        if (this.mode === "web-app" && this.snapshot.hasSuccessfulBuild && this.snapshot.sessionId &&
            !this.backgroundRunnerRequested && !this.snapshot.activeRequestId) {
          this.backgroundRunnerRequested = true;
          this.sendWire({ type: "start_dev_server", payload: {
            projectId: this.projectId, sessionId: this.snapshot.sessionId, background: true,
          } });
        }
        this.flushPendingGeneration();
        break;
      }

      case "plan_state":
      case "plan_questions":
      case "plan_ready":
      case "plan_revision_completed": {
        const state = event.planState as BuilderConversationSnapshot["planState"] | undefined;
        if (!state) break;
        this.restorePlanInput(state);
        const messages = state.assetBatch
          ? upsertPlanAssetMessage(
              this.snapshot.messages,
              state,
              state.generatedAssets || [],
              state.assetBatch,
              requestId,
            )
          : this.snapshot.messages;
        this.snapshot = {
          ...this.snapshot,
          messages,
          planState: state,
          mode: state.status === "approved" || state.status === "building" ? "build" : "plan",
          activeRequestId: event.type === "plan_state" ? this.snapshot.activeRequestId : null,
          phase: state.status === "generating" ? "analyzing" : state.status === "building" ? "preparing" : this.snapshot.phase,
          error: null,
        };
        break;
      }

      case "asset_batch_started":
      case "asset_started":
      case "asset_generated":
      case "asset_generation_failed":
      case "asset_batch_completed": {
        const current = this.snapshot.planState;
        const asset = event.asset as GeneratedAsset | undefined;
        const origin = event.origin === "build" || asset?.origin === "build" ? "build" : "plan";
        const eventStatus: NonNullable<ChatMessage["generatedAssetBatch"]>["status"] = event.type === "asset_batch_started" || event.type === "asset_started" || event.type === "asset_generated"
          ? "generating"
          : event.type === "asset_generation_failed"
            ? "failed"
            : event.status === "failed" || event.error
              ? "failed"
              : "completed";

        if (origin === "build") {
          const batchId = typeof event.batchId === "string" ? event.batchId : requestId || "build-image";
          const messageId = `generated-assets-${batchId}`;
          const messages = [...this.snapshot.messages];
          const messageIndex = messages.findIndex((message) => message.id === messageId);
          const previous = messageIndex >= 0 ? messages[messageIndex] : undefined;
          const assets = [...(previous?.generatedAssets || [])];
          if (asset) {
            const assetIndex = assets.findIndex((item) => item.id === asset.id);
            if (assetIndex >= 0) assets[assetIndex] = { ...assets[assetIndex], ...asset };
            else assets.push(asset);
            assets.sort((left, right) => left.sequence - right.sequence);
          }
          const total = typeof event.total === "number" ? event.total : previous?.generatedAssetBatch?.total || 1;
          const completed = typeof event.completed === "number"
            ? event.completed
            : assets.filter((item) => item.status === "ready").length;
          const generatedMessage = {
            id: messageId,
            sender: "ai" as const,
            text: "",
            timestamp: previous?.timestamp || new Date().toISOString(),
            kind: "generated-assets" as const,
            requestId: requestId || previous?.requestId,
            generatedAssets: assets,
            generatedAssetBatch: {
              id: batchId,
              origin: "build" as const,
              status: eventStatus,
              total,
              completed,
              ...(typeof event.error === "string" ? { error: event.error } : {}),
            },
          };
          if (messageIndex >= 0) messages[messageIndex] = generatedMessage;
          else messages.push(generatedMessage);
          this.snapshot = {
            ...this.snapshot,
            messages,
            error: event.type === "asset_generation_failed"
              ? (typeof event.error === "string" ? event.error : "Image generation failed.")
              : this.snapshot.error,
          };
          break;
        }

        const assets = [...(current?.generatedAssets || [])];
        if (asset) {
          const index = assets.findIndex((item) => item.id === asset.id);
          if (index >= 0) assets[index] = { ...assets[index], ...asset };
          else assets.push(asset);
          assets.sort((left, right) => left.sequence - right.sequence);
        }
        const total = typeof event.total === "number"
          ? event.total
          : current?.assetBatch?.total || assets[0]?.total || 0;
        const completed = typeof event.completed === "number"
          ? event.completed
          : assets.filter((item) => item.status === "ready").length;
        const batchId = typeof event.batchId === "string" ? event.batchId : current?.assetBatch?.id || "asset-batch";
        const messageBatch: ChatMessage["generatedAssetBatch"] = {
          id: batchId,
          status: eventStatus,
          total,
          completed,
          ...(typeof event.error === "string" ? { error: event.error } : {}),
        };
        const messages = upsertPlanAssetMessage(
          this.snapshot.messages,
          current,
          assets,
          messageBatch,
          requestId,
        );
        this.snapshot = {
          ...this.snapshot,
          ...(current ? {
            planState: {
              ...current,
              generatedAssets: assets,
              assetBatch: messageBatch,
            },
          } : {}),
          messages,
          error: event.type === "asset_generation_failed" ? (typeof event.error === "string" ? event.error : "Image generation failed.") : this.snapshot.error,
        };
        break;
      }

      case "plan_approved": {
        const state = event.planState as BuilderConversationSnapshot["planState"] | undefined;
        const buildPrompt = typeof event.buildPrompt === "string" ? event.buildPrompt.trim() : "";
        const approvedInput = this.planInput && buildPrompt
          ? { ...this.planInput, prompt: buildPrompt, mode: "build" as const }
          : null;
        if (!state || !approvedInput) {
          this.snapshot = {
            ...this.snapshot,
            activeRequestId: null,
            phase: "failed",
            error: "The approved plan could not be transferred to the Builder. Please retry approval.",
          };
          break;
        }
        const buildRequestId = requestId || id("plan-build");
        this.pendingInput = { requestId: buildRequestId, input: approvedInput };
        this.planBuildRequestIds.add(buildRequestId);
        const approvedMessages = state?.assetBatch
          ? upsertPlanAssetMessage(
              this.snapshot.messages,
              state,
              state.generatedAssets || [],
              state.assetBatch,
              requestId,
            )
          : this.snapshot.messages;
        this.snapshot = {
          ...this.snapshot,
          messages: approvedMessages,
          planState: { ...state, status: "building" },
          mode: "build",
          activeRequestId: buildRequestId,
          phase: this.snapshot.podStatus === "ready" ? "analyzing" : "preparing",
          error: null,
          updatedAt: now(),
        };
        void this.flushPendingGeneration();
        break;
      }

      case "plan_skipped": {
        this.planInput = null;
        this.snapshot = {
          ...this.snapshot,
          planState: undefined,
          mode: "plan",
          activeRequestId: null,
          phase: this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
          error: null,
          updatedAt: now(),
        };
        break;
      }

      case "plan_intro_skipped": {
        this.snapshot = {
          ...this.snapshot,
          planState: undefined,
          mode: "plan",
          activeRequestId: null,
          phase: this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
          error: null,
          updatedAt: now(),
        };
        break;
      }

      case "plan_conversation_reply": {
        this.snapshot = {
          ...this.snapshot,
          mode: "plan",
          planState: undefined,
          activeRequestId: null,
          phase: this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
          error: null,
          updatedAt: now(),
        };
        break;
      }

      case "plan_status": {
        this.snapshot = {
          ...this.snapshot,
          phase: "analyzing",
          planState: this.snapshot.planState
            ? { ...this.snapshot.planState, status: "generating" }
            : this.snapshot.planState,
        };
        break;
      }

      case "pod_status": {
        const status = event.status === "ready" ? "ready" : event.status === "booting" ? "booting" : "stopped";
        const runtime = { ...this.snapshot, podStatus: status,
          livePreviewUrl: status === "stopped" ? null : this.snapshot.livePreviewUrl } as BuilderConversationSnapshot;
        this.snapshot = {
          ...runtime,
          previewMode: status === "booting" ? this.snapshot.previewMode : this.previewFor(runtime),
          isServerRestarting: status === "booting",
          phase: this.snapshot.activeRequestId && status !== "ready" ? "preparing" : this.snapshot.phase,
        };
        if (status === "ready") this.flushPendingGeneration();
        break;
      }

      case "runner_status_update": {
        const runnerStatus = normalizeBuilderRunnerStatus(event.state);
        const ready = runnerStatus === "active" || runnerStatus === "idle";
        const restoring = runnerStatus === "restoring";
        const failed = runnerStatus === "failed";
        const stopped = failed || runnerStatus === "none" || runnerStatus === "draining";
        const previewUrl = typeof event.previewUrl === "string" ? event.previewUrl : null;
        if (stopped && !this.snapshot.activeRequestId) this.livePreviewRequested = false;
        this.snapshot = {
          ...this.snapshot,
          runnerStatus,
          runnerQueuePosition: typeof event.queuePosition === "number" ? event.queuePosition : null,
          livePreviewUrl: stopped ? null : previewUrl || this.snapshot.livePreviewUrl,
          previewMode: this.wantsLivePreview() && ready && (previewUrl || this.snapshot.livePreviewUrl) && this.snapshot.hasSuccessfulBuild
            ? "live" : stopped ? this.snapshot.staticPreviewUrl ? "static" : "none" : this.snapshot.previewMode,
          podStatus: ready ? "ready" : stopped ? "stopped" : "booting",
          isServerRestarting: !ready && !stopped,
          phase: !this.snapshot.activeRequestId && this.snapshot.staticPreviewUrl
            ? ["failed", "cancelled"].includes(this.snapshot.phase) ? this.snapshot.phase : "ready" : restoring
            ? "restoring"
            : failed
              ? "failed"
              : ready && this.snapshot.phase === "restoring"
                ? this.snapshot.hasSuccessfulBuild ? "ready" : "idle"
                : !ready ? "preparing" : this.snapshot.phase,
          error: failed && this.snapshot.activeRequestId ? "The development environment failed to start. Please retry." : this.snapshot.error,
        };
        if (ready) this.flushPendingGeneration();
        // A passive Builder connection must not allocate a runner. Only retry
        // a missing runner when a generation is actually active/resuming.
        if (
          runnerStatus === "none" &&
          !this.runnerResumeRequested &&
          this.snapshot.sessionId &&
          this.snapshot.activeRequestId
        ) {
          this.runnerResumeRequested = true;
          this.sendWire({
            type: "start_dev_server",
            payload: { projectId: this.projectId, sessionId: this.snapshot.sessionId },
          });
        } else if (runnerStatus === "queued" || runnerStatus === "allocating" || ready) {
          this.runnerResumeRequested = false;
        }
        break;
      }

      case "server_restarting":
        this.snapshot = { ...this.snapshot, isServerRestarting: true, phase: "preparing",
          previewMode: this.snapshot.staticPreviewUrl ? "static" : this.snapshot.previewMode };
        break;

      case "preview_url_update": {
        const url = typeof event.url === "string" ? event.url : null;
        const hasSuccessfulBuild =
          typeof event.hasSuccessfulBuild === "boolean"
            ? event.hasSuccessfulBuild
            : this.snapshot.hasSuccessfulBuild;
        const canUseLivePreview = Boolean(
          this.wantsLivePreview() && url &&
            hasSuccessfulBuild &&
            this.snapshot.podStatus === "ready",
        );
        this.snapshot = {
          ...this.snapshot,
          livePreviewUrl: url,
          hasSuccessfulBuild,
          isServerRestarting: false,
          previewMode: canUseLivePreview ? "live" : this.snapshot.previewMode,
        };
        break;
      }

      case "status_update": {
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) break;
        const hasSuccessfulBuild =
          typeof event.hasSuccessfulBuild === "boolean"
            ? event.hasSuccessfulBuild
            : this.snapshot.hasSuccessfulBuild;
        this.snapshot = {
          ...this.snapshot,
          hasSuccessfulBuild,
          phase:
            this.snapshot.phase === "building" ||
            this.snapshot.phase === "fixing" ||
            this.snapshot.phase === "preparing" ||
            this.snapshot.phase === "restoring"
              ? this.snapshot.phase
              : "analyzing",
          activeRequestId: requestId ?? this.snapshot.activeRequestId,
        };
        break;
      }

      case "request_status": {
        const data = event.data as { status?: string; metadata?: { buildDetected?: boolean; hasSuccessfulBuild?: boolean } } | undefined;
        const status = data?.status;
        const buildDetected = Boolean(data?.metadata?.buildDetected || this.snapshot.buildDetected);
        const hasSuccessfulBuild = data?.metadata?.hasSuccessfulBuild ?? this.snapshot.hasSuccessfulBuild;
        const terminal = status === "completed" || status === "cancelled" || status === "error";
        const failedOrCancelled = status === "error" || status === "cancelled";
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) break;
        const needsErrorHistory = this.mode === "web-app" && status === "error" && !this.snapshot.messages.some(message =>
          message.requestId === (requestId ?? this.snapshot.activeRequestId) && message.kind === "error");
        const repairingBuild = this.snapshot.messages.some(message =>
          message.requestId === (requestId ?? this.snapshot.activeRequestId) && message.activity?.repairing);
        this.snapshot = {
          ...this.snapshot,
          // A terminal status can arrive without its error body. Keep the
          // watcher alive until saved history supplies that missing message.
          activeRequestId: needsErrorHistory ? requestId ?? this.snapshot.activeRequestId
            : failedOrCancelled || (terminal && !buildDetected) ? null : requestId ?? this.snapshot.activeRequestId,
          buildDetected: failedOrCancelled ? false : buildDetected,
          hasSuccessfulBuild,
          messages: failedOrCancelled
            ? settleRequestActivities(this.snapshot.messages, requestId ?? this.snapshot.activeRequestId ?? undefined, status === "error" ? "failed" : "cancelled", status === "error" ? this.snapshot.error || undefined : undefined)
            : this.snapshot.messages,
          previewMode:
            failedOrCancelled
              ? this.previewFor(this.snapshot)
              : buildDetected && hasSuccessfulBuild && this.snapshot.livePreviewUrl
              ? "live"
              : this.snapshot.previewMode,
          phase:
            status === "cancelled"
              ? "cancelled"
              : status === "error"
                ? "failed"
                : terminal && !buildDetected
                  ? hasSuccessfulBuild
                    ? "ready"
                    : "idle"
                  : terminal && buildDetected
                    ? "preparing"
                  : buildDetected
                    ? repairingBuild ? "fixing" : "generating"
                    : status === "initializing" || status === "processing"
                      ? "analyzing"
                      : "generating",
        };
        break;
      }

      case "project_metadata_updated": {
        const status = projectStatusOf(event.status) ?? this.snapshot.projectStatus;
        this.snapshot = {
          ...this.snapshot,
          projectStatus: status,
          projectName: typeof event.name === "string" && event.name.trim() ? event.name : this.snapshot.projectName,
          phase:
            status === "restoring"
              ? "restoring"
              : this.snapshot.phase === "restoring"
                ? this.snapshot.hasSuccessfulBuild
                  ? "ready"
                  : "idle"
                : this.snapshot.phase,
          hasSuccessfulBuild:
            typeof event.hasSuccessfulBuild === "boolean"
              ? event.hasSuccessfulBuild
              : this.snapshot.hasSuccessfulBuild,
        };
        break;
      }

      case "new_message": {
        const raw = event.message as {
          role?: string;
          parts?: Array<{ text?: string }>;
          files?: ChatAttachment[];
          timestamp?: string;
          requestId?: string;
          authorId?: string;
          connectorIds?: unknown;
          replayOfRequestId?: string;
          stepId?: string;
        } | undefined;
        if (!raw) break;
        const sender = raw.role === "user" ? "user" : "ai";
        const messageRequestId = raw.requestId || requestId;
        if (isSecurityScanNotice(messageRequestId)) break;
        const messageText = raw.parts?.map((part) => part.text || "").join("") || "";
        if (isInternalApprovedPlanMessage({ sender, text: messageText, requestId: messageRequestId })) break;
        const exists = this.snapshot.messages.some(
          (message) => message.requestId === messageRequestId && message.sender === sender && message.kind === "message",
        );
        if (exists && sender === "user" && raw.authorId) {
          this.snapshot = { ...this.snapshot, messages: this.snapshot.messages.map(message =>
            message.sender === "user" && message.requestId === messageRequestId
              ? { ...message, authorId: raw.authorId, replayRestricted: raw.stepId?.startsWith("protected-build-") || message.replayRestricted }
              : message) };
        } else if (!exists) {
          const newMessage: ChatMessage = {
            id: `${sender}-${messageRequestId || id("msg")}`,
            sender,
            text: messageText,
            files: raw.files,
            timestamp: raw.timestamp || now(),
            requestId: messageRequestId,
            authorId: raw.authorId,
            connectorIds: readProjectConnectorIds(raw.connectorIds),
            replayOfRequestId: raw.replayOfRequestId,
            replayRestricted: raw.stepId?.startsWith("protected-build-"),
            kind: "message",
          };
          const isPlanningAcknowledgement = sender === "ai" && messageText.startsWith("I’ll help you plan ");
          const nextMessages = isPlanningAcknowledgement
            ? insertAfterPlanningContext(this.snapshot.messages, newMessage, this.snapshot.planState)
            : [...this.snapshot.messages, newMessage];
          this.snapshot = {
            ...this.snapshot,
            messages: nextMessages,
          };
        }
        break;
      }

      case "run_activity":
      case "active_run_history": {
        const activeId = this.snapshot.activeRequestId;
        if (!requestId || !activeId || (requestId !== activeId && !activeId.startsWith("resuming-"))) break;
        const events = event.type === "run_activity" ? [event] : Array.isArray(event.activities) ? event.activities : [];
        const seen = new Set(this.snapshot.messages.map(message => message.id));
        const activities = events.flatMap(value => {
          const activity = normalizeRunActivity(value);
          if (!activity || activity.requestId !== requestId || seen.has(activity.id)) return [];
          seen.add(activity.id);
          return [activity];
        });
        this.snapshot = { ...this.snapshot, activeRequestId: requestId, messages: [...this.snapshot.messages, ...activities] };
        break;
      }

      case "stream_chunk": {
        const data = event.data as { type?: string; content?: string; clarification?: boolean } | undefined;
        if (data?.type !== "content" || typeof data.content !== "string") break;
        const activeId = this.snapshot.activeRequestId;
        if (requestId && activeId && requestId !== activeId && !activeId.startsWith("resuming-")) break;
        if (!activeId && (this.snapshot.phase === "cancelled" || this.snapshot.phase === "failed" ||
          (requestId && Object.hasOwn(this.snapshot.runCards ?? {}, requestId)))) break;
        const messageId = `ai-${requestId}`;
        const index = this.snapshot.messages.findIndex((message) => message.id === messageId);
        const messages = [...this.snapshot.messages];
        if (index === -1) {
          messages.push({
            id: messageId,
            sender: "ai",
            text: data.content,
            timestamp: now(),
            requestId,
            kind: data.clarification ? "clarification" : "message",
            isStreaming: true,
          });
        } else {
          messages[index] = { ...messages[index], text: messages[index].text + data.content, isStreaming: true };
        }
        this.snapshot = {
          ...this.snapshot,
          messages,
          phase:
            this.snapshot.phase === "building" ||
            this.snapshot.phase === "fixing" ||
            this.snapshot.phase === "preparing"
              ? this.snapshot.phase
              : this.snapshot.buildDetected
                ? "generating"
                : "analyzing",
        };
        break;
      }

      case "project_file_changed": {
        if (typeof event.path !== "string" || !event.path) break;
        const editedPath = event.path.replaceAll("\\", "/").replace(/^\/app\//, "").replace(/^\.\//, "");
        this.snapshot = { ...this.snapshot, fileContentVersions: {
          ...this.snapshot.fileContentVersions,
          [editedPath]: (this.snapshot.fileContentVersions?.[editedPath] ?? 0) + 1,
        } };
        break;
      }

      case "github_sync_saved":
      case "direct_code_saved":
      case "visual_edit_saved": {
        if (!Array.isArray(event.messages)) break;
        const messages = event.messages.filter((message): message is ChatMessage =>
          (message?.sender === "user" || message?.sender === "ai") && typeof message.id === "string" &&
          typeof message.text === "string" && typeof message.timestamp === "string" &&
          !this.snapshot.messages.some(current => current.id === message.id));
        const runCard = normalizeRunCard(event.runCard);
        const current = requestId ? this.snapshot.runCards?.[requestId] : undefined;
        if (current?.revision && runCard?.revision && current.revision > runCard.revision) break;
        if (messages.length || (requestId && runCard)) this.snapshot = { ...this.snapshot,
          messages: [...this.snapshot.messages, ...messages],
          runCards: requestId && runCard ? { ...this.snapshot.runCards, [requestId]: runCard } : this.snapshot.runCards,
        };
        break;
      }

      case "ui_edit_update": {
        const edit = event.edit as { path?: string; action?: string } | undefined;
        if (!edit?.path) break;
        const messages = [...this.snapshot.messages];
        const lastRequestTimelineMessage = [...messages].reverse().find((message) =>
          message.requestId === requestId && (message.kind === "edits" || message.kind === "generated-assets"),
        );
        const previousEdit = lastRequestTimelineMessage?.kind === "edits" ? lastRequestTimelineMessage : undefined;
        const editGroup = messages.filter((message) => message.requestId === requestId && message.kind === "edits").length;
        const messageId = previousEdit?.id || (editGroup === 0
          ? `edits-${requestId}`
          : `edits-${requestId}-segment-${editGroup + 1}`);
        const index = previousEdit ? messages.findIndex((message) => message.id === messageId) : -1;
        const previous = index === -1 ? [] : messages[index].edits || [];
        const action = edit.action === "write" ? "create" : edit.action === "delete" ? "delete" : "edit";
        const edits = [{ path: edit.path, action } as const, ...previous.filter((item) => item.path !== edit.path)];
        const message: ChatMessage = {
          id: messageId,
          sender: "ai",
          text: "",
          timestamp: previousEdit?.timestamp || now(),
          requestId,
          kind: "edits",
          edits,
        };
        if (index === -1) messages.push(message);
        else messages[index] = message;
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) {
          this.snapshot = { ...this.snapshot, messages };
          break;
        }
        this.snapshot = {
          ...this.snapshot,
          messages,
          buildDetected: true,
          previewMode:
            this.wantsLivePreview() && this.snapshot.hasSuccessfulBuild && this.snapshot.livePreviewUrl
              ? "live"
              : this.snapshot.previewMode,
          phase: this.snapshot.phase === "fixing" ? "fixing" : "generating",
        };
        break;
      }

      case "projectfilesupdate": {
        const { fileTree, virtualFiles } = normalizeFilePayload(event.payload);
        this.snapshot = {
          ...this.snapshot,
          files: virtualFiles.length ? virtualFiles : this.snapshot.files,
          fileTree,
          fileTreeVersion: (this.snapshot.fileTreeVersion || 0) + 1,
        };
        break;
      }

      case "tasks_update": {
        this.snapshot = { ...this.snapshot, tasks: normalizeTasks(event.tasks) };
        break;
      }

      case "credits_updated": {
        this.snapshot = {
          ...this.snapshot,
          creditsBalance:
            typeof event.creditsBalance === "number"
              ? event.creditsBalance
              : typeof event.creditsRemaining === "number"
                ? event.creditsRemaining
                : this.snapshot.creditsBalance,
          creditsConsumed:
            typeof event.creditsConsumed === "number"
              ? event.creditsConsumed
              : this.snapshot.creditsConsumed,
        };
        break;
      }

      case "metrics": {
        this.snapshot = {
          ...this.snapshot,
          usageMetrics: normalizeUsageMetrics(event.data),
        };
        break;
      }

      case "security_tool_step": {
        if (typeof event.stepId !== "string" || typeof event.label !== "string") break;
        const message: ChatMessage = { id: event.stepId, sender: "ai", text: "", timestamp: typeof event.timestamp === "string" ? event.timestamp : now(), requestId, kind: "activity", activity: { id: event.stepId, label: securityTimelineLabel(event.label), status: "completed", tool: "security_review" } };
        if (!this.snapshot.messages.some(m => m.id === message.id)) this.snapshot = { ...this.snapshot, messages: [...this.snapshot.messages, message] };
        break;
      }
      case "connector_request": {
        const connectorRequest = readConnectorRequest(event.connectorRequest);
        if (!connectorRequest || typeof event.stepId !== "string") break;
        const message: ChatMessage = { id: event.stepId, sender: "ai", text: "", timestamp: typeof event.timestamp === "string" ? event.timestamp : now(), requestId, kind: "connector-request", connectorRequest };
        if (!this.snapshot.messages.some(item => item.id === message.id)) this.snapshot = { ...this.snapshot, messages: [...this.snapshot.messages, message] };
        break;
      }
      case "project_secret_request": {
        const secretRequest = readProjectSecretRequest(event.secretRequest);
        if (!secretRequest || typeof event.stepId !== "string") break;
        const message: ChatMessage = {
          id: event.stepId, sender: "ai", text: "", timestamp: typeof event.timestamp === "string" ? event.timestamp : now(),
          requestId, kind: "project-secret-request", secretRequest,
        };
        if (!this.snapshot.messages.some(item => item.id === message.id)) {
          this.snapshot = { ...this.snapshot, messages: [...this.snapshot.messages, message] };
        }
        break;
      }
      case "build_step":
      case "build_status_update": {
        const step = event.step as {
          role?: string;
          requestId?: string;
          status?: string;
          stepId?: string;
          parts?: Array<{ text?: string }>;
          label?: string;
        } | undefined;
        if (!step) break;
        const activityRequestId = requestId ?? step.requestId ?? this.snapshot.activeRequestId ?? undefined;
        const messageId = `activity-${activityRequestId}-${step.role || "build"}`;
        const activity = buildActivityForRequest(
          normalizeBuildActivity(step, messageId),
          Boolean(this.snapshot.activeRequestId && activityRequestId === this.snapshot.activeRequestId),
        );
        const endedPhase = !this.snapshot.activeRequestId &&
          (this.snapshot.phase === "failed" || this.snapshot.phase === "cancelled")
          ? this.snapshot.phase
          : undefined;
        if (endedPhase && (activity.status === "running" || activity.status === "pending")) break;
        const index = this.snapshot.messages.findIndex((message) => message.id === messageId);
        const messages = [...this.snapshot.messages];
        const message: ChatMessage = {
          id: messageId,
          sender: "ai",
          text: "",
          timestamp: now(),
          requestId: activityRequestId,
          kind: "activity",
          activity,
        };
        if (index === -1) messages.push(message);
        else messages[index] = message;
        const completedSuccessfulBuild =
          step.role === "build" &&
          step.status === "completed";
        if (activityRequestId && this.snapshot.activeRequestId && activityRequestId !== this.snapshot.activeRequestId) {
          this.snapshot = { ...this.snapshot, messages };
          break;
        }
        const failedBuild =
          step.role === "build" &&
          step.status === "failed";
        const hasSuccessfulBuild =
          Boolean(this.snapshot.hasSuccessfulBuild) || completedSuccessfulBuild;
        this.snapshot = {
          ...this.snapshot,
          messages,
          buildDetected: true,
          hasSuccessfulBuild,
          previewMode:
            this.wantsLivePreview() && hasSuccessfulBuild && this.snapshot.livePreviewUrl
              ? "live"
              : this.snapshot.previewMode,
          phase:
            endedPhase || (step.role === "publish"
              ? "preparing"
              : failedBuild
                ? "fixing"
                : "building"),
        };
        break;
      }

      case "stream_done": {
        const messages = this.snapshot.messages.map((message) =>
          message.requestId === requestId ? { ...message, isStreaming: false } : message,
        );
        this.snapshot = {
          ...this.snapshot,
          messages,
        };
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) break;
        // A late end-of-stream event must not reopen a failed or cancelled
        // request while its last successful preview remains visible.
        if (this.snapshot.phase !== "failed" && this.snapshot.phase !== "cancelled") {
          const finalizing = this.snapshot.buildDetected || (this.mode === "web-app" && Boolean(this.snapshot.activeRequestId));
          this.snapshot = {
            ...this.snapshot,
            activeRequestId: finalizing ? this.snapshot.activeRequestId : null,
            previewMode: this.previewFor(this.snapshot),
            phase: finalizing ? "preparing" : this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
          };
        }
        break;
      }

      case "generation_settled": {
        const runCard = normalizeRunCard(event.runCard);
        if (requestId && runCard && this.snapshot.messages.some(message => message.requestId === requestId)) this.snapshot = {
          ...this.snapshot,
          runCards: { ...this.snapshot.runCards, [requestId]: runCard },
        };
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) break;
        const hasSuccessfulBuild = this.snapshot.hasSuccessfulBuild || event.hasSuccessfulBuild === true;
        const terminalPhase = this.snapshot.phase === "failed" || this.snapshot.phase === "cancelled";
        const messages = this.snapshot.messages.map(message =>
          message.isStreaming && message.requestId === (requestId ?? this.snapshot.activeRequestId)
            ? { ...message, isStreaming: false } : message);
        this.snapshot = {
          ...this.snapshot,
          messages: !terminalPhase && hasSuccessfulBuild && this.snapshot.planState?.status === "building"
            ? addPlanCompletionSummary(messages, this.snapshot.planState, requestId || this.snapshot.activeRequestId || undefined)
            : messages,
          hasSuccessfulBuild,
          activeRequestId: null,
          buildDetected: false,
          previewMode: this.previewFor({ ...this.snapshot, hasSuccessfulBuild }),
          phase: terminalPhase ? this.snapshot.phase : hasSuccessfulBuild ? "ready" : "idle",
          planState: this.snapshot.planState?.status === "building" ? { ...this.snapshot.planState, status: "approved" } : this.snapshot.planState,
        };
        break;
      }

      case "internal_preview_updated": {
        const success = event.success !== false;
        const url = success && typeof event.url === "string" ? event.url : this.snapshot.staticPreviewUrl;
        // Background snapshots must not settle a newer prompt or remount the
        // connected live iframe. They only advance the saved fallback.
        if (event.background === true) {
          if (success) this.snapshot = { ...this.snapshot, staticPreviewUrl: url, hasSuccessfulBuild: true,
            previewVersion: typeof event.version === "number" ? event.version : this.snapshot.previewVersion,
            previewMode: this.previewFor({ ...this.snapshot, staticPreviewUrl: url, hasSuccessfulBuild: true }) };
          break;
        }
        const wasGenerationFailure = this.snapshot.phase === "failed";
        const wasGenerationCancelled = this.snapshot.phase === "cancelled";
        const hasSuccessfulBuild = Boolean(url || this.snapshot.hasSuccessfulBuild);
        // A delayed upload may finish after a newer prompt has started. Save
        // its fallback URL without completing or changing the newer request.
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) {
          this.snapshot = { ...this.snapshot, staticPreviewUrl: url };
          break;
        }
        const approvedPlanBuild = this.snapshot.planState?.status === "building";
        let messages = settleInternalPublishActivities(this.snapshot.messages, success, requestId ?? this.snapshot.activeRequestId ?? undefined);
        if (success && hasSuccessfulBuild && approvedPlanBuild) {
          messages = addPlanCompletionSummary(messages, this.snapshot.planState, this.snapshot.activeRequestId || requestId);
        }
        const previewMode = this.snapshot.podStatus === "ready" && this.snapshot.livePreviewUrl && hasSuccessfulBuild
          ? "live" : url ? "static"
          : "none";
        this.snapshot = {
          ...this.snapshot,
          messages,
          planState: this.snapshot.planState?.status === "building"
            ? { ...this.snapshot.planState, status: "approved" }
            : this.snapshot.planState,
          staticPreviewUrl: url,
          previewVersion:
            typeof event.version === "number"
              ? event.version
              : this.snapshot.previewVersion,
          previewMode,
          hasSuccessfulBuild,
          activeRequestId: null,
          buildDetected: false,
          isServerRestarting: false,
          phase: success
            ? hasSuccessfulBuild
              ? "ready"
              : "idle"
            : wasGenerationFailure
              ? "failed"
              : wasGenerationCancelled
                ? "cancelled"
                : hasSuccessfulBuild
                  ? "ready"
                  : "failed",
          error: success
            ? null
            : wasGenerationCancelled
              ? null
              : wasGenerationFailure && this.snapshot.error
                ? this.snapshot.error
                : "Cloud preview upload failed. Showing the last successful preview.",
        };
        break;
      }

      case "checkpoint_restored": {
        if (this.snapshot.activeRequestId) break;
        const restoreId = typeof event.operationId === "string" ? event.operationId : event.checkpointId;
        this.snapshot = {
          ...this.snapshot,
          projectStatus: "active",
          phase: "ready",
          activeRequestId: null,
          buildDetected: false,
          checkpointRestoreId: typeof restoreId === "string" ? restoreId : this.snapshot.checkpointRestoreId,
          checkpointRestoreSource: event.source === "github" ? "github" : undefined,
          previewMode: this.previewFor(this.snapshot),
        };
        break;
      }

      case "error": {
        const code = typeof event.code === "string" ? event.code : "";
        const message =
          typeof event.error === "string"
            ? event.error
            : typeof event.message === "string"
              ? event.message
              : "Builder request failed.";
        if (code === "RUNNER_START_FAILED") this.pendingInput = null;
        // Main sends this response before taking a generation lock or reserving credits.
        // Reconnect only on explicit rejection. A dropped socket alone cannot establish that.
        const submitted = this.submittedInput;
        if (code === "SERVER_RESTARTING" && this.pendingInput?.restartRetries &&
            this.pendingInput.requestId === requestId && this.snapshot.activeRequestId === requestId) break;
        if (code === "SERVER_RESTARTING" && submitted && submitted.requestId === requestId &&
            this.snapshot.activeRequestId === requestId && (submitted.restartRetries ?? 0) < MAX_PENDING_SOCKET_ATTEMPTS &&
            (this.socket || this.httpStreamAbort)) {
          submitted.restartRetries = (submitted.restartRetries ?? 0) + 1;
          this.pendingInput = submitted;
          this.submittedInput = null;
          this.snapshot = { ...this.snapshot, phase: "preparing", error: null };
          if (this.socket) this.scheduleSocketReconnect(this.socket);
          else this.httpStreamAbort?.abort();
          break;
        }
        if (code === "RUNNER_DRAINING" && this.submittedInput?.requestId === requestId && this.snapshot.activeRequestId === requestId) {
          this.pendingInput = this.submittedInput;
          this.runnerResumeRequested = false;
          this.snapshot = { ...this.snapshot, activeRequestId: requestId!, podStatus: "stopped", phase: "preparing", error: null };
          break;
        }
        if (code === "POD_NOT_READY") {
          this.snapshot = { ...this.snapshot, podStatus: "booting", phase: "preparing" };
          break;
        }
        if (code === "CONCURRENT_REQUEST") {
          this.snapshot = {
            ...this.snapshot,
            activeRequestId: this.snapshot.activeRequestId || `concurrent-${this.snapshot.sessionId || "session"}`,
            messages: this.snapshot.messages.filter(
              (item) => !requestId || item.requestId !== requestId || item.sender !== "user",
            ),
            error: null,
          };
          break;
        }
        if (
          code === "CREDITS_EXHAUSTED" ||
          code === "MEMBER_CREDIT_LIMIT" ||
          code === "COLLABORATOR_CREDIT_LIMIT" ||
          code === "ROLE_VIOLATION" ||
          code === "OWNERSHIP_VIOLATION"
        ) {
          this.snapshot = {
            ...this.snapshot,
            activeRequestId: null,
            phase: this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
            error: null,
            previewMode: this.previewFor(this.snapshot),
            messages: [
              ...this.snapshot.messages,
              {
                id: id("error"),
                sender: "ai",
                text: message,
                timestamp: now(),
                requestId,
                kind: "error",
              },
            ],
          };
          break;
        }
        const failureRequestId = requestId ?? this.snapshot.activeRequestId ?? undefined;
        const failureId = failureRequestId ? `generation-error-${failureRequestId}` : id("error");
        const messages = this.snapshot.messages.filter(item => item.id !== failureId);
        messages.push({ id: failureId, sender: "ai", text: message, timestamp: now(), requestId: failureRequestId, kind: "error" });
        const settledMessages = settleRequestActivities(messages, failureRequestId, "failed", message);
        if (requestId && this.snapshot.activeRequestId && requestId !== this.snapshot.activeRequestId) {
          this.snapshot = { ...this.snapshot, messages: settledMessages };
          break;
        }
        if (this.pendingInput?.requestId === failureRequestId) this.pendingInput = null;
        if (this.submittedInput?.requestId === failureRequestId) this.submittedInput = null;
        this.snapshot = {
          ...this.snapshot,
          planState: this.snapshot.planState?.status === "building"
            ? { ...this.snapshot.planState, status: "approved" }
            : this.snapshot.planState,
          activeRequestId: null,
          buildDetected: false,
          messages: settledMessages,
          phase: "failed",
          error: message,
          previewMode: this.previewFor(this.snapshot),
        };
        break;
      }
    }

    this.snapshot = { ...this.snapshot, updatedAt: now() };
    this.emitSnapshot();
  }

  private log(direction: BuilderEventLogEntry["direction"], type: string, payload: unknown) {
    const envelope = isBuilderWireEnvelope(payload) ? payload : null;
    const entry: BuilderEventLogEntry = {
      id: id("event"),
      sequence: typeof envelope?.sequence === "number" ? envelope.sequence : undefined,
      timestamp: now(),
      direction,
      type,
      requestId: envelope && typeof envelope.requestId === "string" ? envelope.requestId : undefined,
      sessionId: this.snapshot.sessionId ?? undefined,
      payload,
    };
    this.snapshot = {
      ...this.snapshot,
      eventLog: [...(this.snapshot.eventLog || []), entry].slice(-300),
    };
  }

  private emitSnapshot() {
    const event: BuilderClientEvent = { type: "snapshot", snapshot: this.getSnapshot() };
    for (const listener of this.listeners) listener(event);
  }
}

/** Real Web-App transport using the same snapshot/reducer contract as the mock. */
export class ProductionBuilderClient extends ServerMockBuilderClient {
  constructor(projectId: string) {
    super(projectId, "web-app");
  }
}
