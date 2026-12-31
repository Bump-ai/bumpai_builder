/** Builder surface types (docs/pages/web-app/builder.md, components/builder-components.md). */

export type BuilderMoreView = "analytics" | "payments" | "data" | "auth" | "domains" | "connectors" | "security" | "usage" | "settings" | "secrets" | "git";
export type BuilderView = "preview" | "files" | "code" | BuilderMoreView;
export type PreviewDevice = "desktop" | "tablet" | "mobile";
export type BuilderMode = "build" | "plan";

export interface PlanQuestionOption {
  id: string;
  label: string;
  description?: string;
}

export interface PlanQuestion {
  id: string;
  question: string;
  options: PlanQuestionOption[];
  allowCustom?: boolean;
}

export type GeneratedAssetStatus = "queued" | "generating" | "ready" | "failed" | "superseded";

export interface GeneratedAsset {
  id: string;
  origin?: "plan" | "build";
  requestId?: string;
  batchId: string;
  assetKey: string;
  title: string;
  prompt: string;
  purpose: string;
  route?: string;
  altText?: string;
  aspectRatio?: string;
  status: GeneratedAssetStatus;
  url?: string;
  publicPath?: string;
  publicUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  error?: string;
  sequence: number;
  total: number;
  createdAt: string;
}

export interface GeneratedAssetBatch {
  id: string;
  origin?: "plan" | "build";
  status: "queued" | "generating" | "completed" | "failed" | "cancelled";
  total: number;
  completed: number;
  error?: string;
}

export interface BuilderPlanState {
  connectorIds?: import("../lib/builder/connectors").ProjectConnectorId[];
  status: "idle" | "questions" | "generating" | "plan" | "approved" | "building";
  prompt: string;
  questions: PlanQuestion[];
  answers: Record<string, string>;
  plan: string | null;
  revision: number;
  /** Persisted model lets a refreshed planning session resume safely. */
  model?: string;
  generatedAssets?: GeneratedAsset[];
  assetBatch?: GeneratedAssetBatch;
}

export interface FileNode {
  name: string;
  path: string;
  type: "file" | "folder";
  children?: FileNode[];
}

export interface ProjectFile {
  path: string;
  name: string;
  content: string;
  language?: string;
}

export type TaskStatus = "todo" | "in_progress" | "done" | "blocked";

export interface BuilderTask {
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
}

export interface Checkpoint {
  id: string;
  title: string;
  createdAt: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  /** Compact, conversation-local UI name such as "Image 1". */
  label?: string;
  url: string;
  type?: string;
  /** Real Web-App pod path returned by the attachment upload endpoint. */
  path?: string;
  /** Server-owned unique filename used by secure chat-image URLs. */
  filename?: string;
  /** Original backend field retained for production WebSocket payloads. */
  mimeType?: string;
  /** Images stay available to later turns even after their original message. */
  isReference?: boolean;
}

export type BuilderMessageKind = "message" | "clarification" | "edits" | "activity" | "generated-assets" | "notice" | "error" | "project-secret-request" | "connector-request";
export type BuilderActivityStatus = "pending" | "running" | "completed" | "failed" | "cancelled" | "unknown";
export type BuilderFileAction = "create" | "edit" | "delete";

export interface BuilderFileEdit {
  path: string;
  action: BuilderFileAction;
  timestamp?: string;
}

export interface BuilderActivity {
  id: string;
  label: string;
  detail?: string;
  progress?: number;
  status: BuilderActivityStatus;
  tool?: string;
  repairing?: boolean;
  timelineDetail?: import("../lib/builder/run-timeline").TimelineDetail;
  timelineLabel?: string;
}

export interface ChatMessage {
  id: string;
  sender: "user" | "ai";
  text: string;
  files?: ChatAttachment[];
  timestamp: string;
  isNotice?: boolean;
  kind?: BuilderMessageKind;
  requestId?: string;
  authorId?: string;
  connectorIds?: import("../lib/builder/connectors").ProjectConnectorId[];
  replayOfRequestId?: string;
  replayRestricted?: boolean;
  isStreaming?: boolean;
  edits?: BuilderFileEdit[];
  activity?: BuilderActivity;
  connectorRequest?: import("../lib/builder/connectors").ConnectorRequest;
  secretRequest?: import("../lib/builder/secret-request").ProjectSecretRequest;
  generatedAssets?: GeneratedAsset[];
  generatedAssetBatch?: GeneratedAssetBatch;
}

export interface BuilderRunCard {
  title: string;
  savedSource: boolean;
  revision?: string;
  fileCount?: number;
}

export interface BuilderVirtualFile {
  path: string;
  content: string;
  language?: string;
  updatedAt: string;
}

export interface BuilderSourceBundleFile {
  path: string;
  name: string;
  content: string;
  language?: string;
  sizeBytes: number;
}

export interface BuilderSourceBundle {
  schemaVersion: 1;
  projectId: string;
  checkpointId: string | null;
  generation: string;
  files: BuilderSourceBundleFile[];
  omittedFileCount: number;
  omitted: Array<{ path: string; sizeBytes: number; reason: string }>;
  truncated: boolean;
}

export interface BuilderPreviewSnapshot {
  html: string;
  routes: string[];
  version: number;
  updatedAt: string;
}

export interface BuilderUsageMetrics {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  processingTime?: number;
  durationMs?: number;
  [key: string]: number | undefined;
}

export type BuilderConnectionStatus = "disconnected" | "connecting" | "authenticating" | "connected" | "reconnecting";
export type BuilderPodStatus = "stopped" | "booting" | "ready";
export type BuilderRunnerStatus = "none" | "queued" | "allocating" | "restoring" | "active" | "idle" | "draining" | "failed";
export type BuilderPreviewMode = "none" | "static" | "live";
export type BuilderProjectStatus = "creating" | "active" | "restoring" | "archived" | "deleted";

export interface BuilderEventLogEntry {
  id: string;
  sequence?: number;
  timestamp: string;
  direction: "client" | "server";
  type: string;
  requestId?: string;
  sessionId?: string;
  payload: unknown;
}

export type BuilderGenerationPhase =
  | "idle"
  | "analyzing"
  | "generating"
  | "building"
  | "fixing"
  | "preparing"
  | "restoring"
  | "ready"
  | "failed"
  | "cancelled";

export interface BuilderConversationSnapshot {
  projectName?: string;
  projectId: string;
  messages: ChatMessage[];
  runCards?: Record<string, BuilderRunCard>;
  /** True only after authoritative conversation history has been hydrated. */
  historyLoaded?: boolean;
  files: BuilderVirtualFile[];
  fileTree?: FileNode[];
  fileTreeVersion?: number;
  /** Per-path invalidation from runner edits; file contents remain lazy. */
  fileContentVersions?: Record<string, number>;
  references: ChatAttachment[];
  preview: BuilderPreviewSnapshot | null;
  phase: BuilderGenerationPhase;
  activeRequestId: string | null;
  error: string | null;
  updatedAt: string;
  sessionId?: string | null;
  aiProjectId?: string | null;
  projectStatus?: BuilderProjectStatus;
  connectionStatus?: BuilderConnectionStatus;
  podStatus?: BuilderPodStatus;
  runnerStatus?: BuilderRunnerStatus;
  runnerQueuePosition?: number | null;
  hasSuccessfulBuild?: boolean;
  previewMode?: BuilderPreviewMode;
  staticPreviewUrl?: string | null;
  livePreviewUrl?: string | null;
  isServerRestarting?: boolean;
  buildDetected?: boolean;
  tasks?: BuilderTask[];
  creditsBalance?: number | null;
  creditsConsumed?: number | null;
  usageMetrics?: BuilderUsageMetrics | null;
  previewVersion?: number;
  /** Identifies the last completed source restore so the preview can reload once. */
  checkpointRestoreId?: string;
  checkpointRestoreSource?: "github";
  eventLog?: BuilderEventLogEntry[];
  mode?: BuilderMode;
  planState?: BuilderPlanState;
}

export interface SendBuilderMessageInput {
  reasoningEffort?: import("../lib/builder/reasoning-effort").ReasoningEffort;
  prompt: string;
  connectorIds?: import("../lib/builder/connectors").ProjectConnectorId[];
  files: ChatAttachment[];
  model: string;
  selectedKeyId: string | null;
  /** Provider of the selected key, used for the dashboard's early access gate. */
  selectedKeyProvider?: ApiKeyProvider | null;
  /** Build is the default. Plan asks clarifying questions without editing files. */
  mode?: BuilderMode;
  /** Explicit creator choice from the Data setup wizard. */
  dataSetup?: { copyExamples: boolean };
  /** Server-owned selection; never put scan evidence into visible chat text. */
  securityRepairId?: string;
  replay?: { requestId: string; operationId: string };
}

/**
 * BYOK provider API keys (docs: UnifiedKeySelector / ApiKeySettings / useApiKey).
 * Backend-owned + encrypted server-side; the stored-key list is empty locally,
 * leaving the always-available "Platform Key" as the default.
 */
export type ApiKeyProvider = "gemini" | "openai" | "opencode" | "ollama" | "deepseek";
export interface ApiKey {
  id: string;
  provider: ApiKeyProvider;
  label: string;
  maskedKey?: string | null;
  isDefault?: boolean;
  schemaVersion?: 1 | 2;
  migrationRequired?: boolean;
}
export interface ApiKeyInput {
  provider: ApiKeyProvider;
  label: string;
  key: string;
}

export type SiteVisibility = "public" | "workspace" | "selected";

export interface CustomDomain {
  name: string;
  status: "pending" | "active" | "failed";
  txtRecords?: Array<{ name: string; value: string }>;
  cnameRecord?: { name: string; value: string };
  authentication?: {
    status: "not_connected" | "ready" | "action_required";
    message?: string;
    code?: string;
  };
}

export interface PublishState {
  isPublished: boolean;
  subdomain: string;
  publishedUrl: string | null;
  visibility: SiteVisibility;
  allowedMembers: string[];
  customDomain: CustomDomain | null;
  lastPublishedAt: string | null;
}
