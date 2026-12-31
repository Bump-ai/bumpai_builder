import type { BuilderMode, BuilderPlanState, BuilderRunCard, BuilderTask, BuilderVirtualFile, ChatAttachment, ChatMessage, FileNode, GeneratedAsset } from "@/types";
import type { ReasoningEffort } from "./reasoning-effort";

export type WireRequestStatus =
  | "initializing"
  | "processing"
  | "streaming"
  | "completed"
  | "error"
  | "cancelled";

export interface BuilderWireEnvelope {
  type: string;
  sequence?: number;
  timestamp?: number | string;
  sessionId?: string;
  requestId?: string;
  [key: string]: unknown;
}

export type BuilderClientWireMessage =
  | { type: "authenticate"; token: string }
  | { type: "register"; sessionId: string }
  | { type: "start_dev_server"; payload: { projectId: string; sessionId: string; background?: boolean } }
  | { type: "getprojectfiles" }
  | {
      type: "plan_start";
      payload: {
        requestId: string;
        prompt: string;
        connectorIds?: import("./connectors").ProjectConnectorId[];
        sessionId: string;
        projectId: string;
        files: Array<any>;
        model: string;
        reasoningEffort?: ReasoningEffort;
        apiKey?: string;
        apiKeyId?: string;
      };
    }
  | {
      type: "plan_answers";
      payload: { projectId: string; sessionId: string; answers: Record<string, string>; model: string; reasoningEffort?: ReasoningEffort; apiKey?: string; apiKeyId?: string };
    }
  | {
      type: "plan_revision";
      payload: { projectId: string; sessionId: string; instruction: string; model: string; reasoningEffort?: ReasoningEffort; apiKey?: string; apiKeyId?: string };
    }
  | {
      type: "plan_approve";
      payload: {
        projectId: string;
        sessionId: string;
        model: string;
        reasoningEffort?: ReasoningEffort;
        prompt: string;
        files: Array<any>;
        apiKey?: string;
        apiKeyId?: string;
      };
    }
  | {
      type: "plan_skip";
      payload: {
        projectId: string;
        sessionId: string;
        requestId: string;
      };
    }
  | {
      type: "generate";
      payload: {
        requestId: string;
        prompt: string;
        connectorIds?: import("./connectors").ProjectConnectorId[];
        sessionId: string;
        projectId: string;
        files: Array<{
          path?: string;
          mimeType?: string;
          url: string;
          name: string;
          label?: string;
          id?: string;
          type?: string;
          filename?: string;
          isReference?: boolean;
        }>;
        model: string;
        reasoningEffort?: ReasoningEffort;
        selectedKeyId?: string | null;
        apiKey?: string;
        apiKeyId?: string;
        approvedPlanBuild?: boolean;
        dataSetup?: { copyExamples: boolean };
        securityRepairId?: string;
        replay?: { requestId: string; operationId: string };
      };
    };

export interface BuilderBootstrap {
  projectId: string;
  aiProjectId: string;
  sessionId: string;
  projectStatus: string;
  podStatus: "stopped" | "booting" | "ready";
  hasSuccessfulBuild: boolean;
  staticPreviewUrl: string | null;
  livePreviewUrl: string | null;
  messages: ChatMessage[];
  runCards?: Record<string, BuilderRunCard>;
  files: BuilderVirtualFile[];
  fileTree?: FileNode[];
  references: ChatAttachment[];
  tasks: BuilderTask[];
  activeRequest: {
    requestId: string;
    status: WireRequestStatus;
    buildDetected: boolean;
  } | null;
  planState?: BuilderPlanState;
  mode?: BuilderMode;
}

export type MockBuilderBootstrap = BuilderBootstrap;

export interface ProjectFilesWireEvent extends BuilderWireEnvelope {
  type: "projectfilesupdate";
  payload: BuilderVirtualFile[];
}

export interface TasksWireEvent extends BuilderWireEnvelope {
  type: "tasks_update";
  tasks: BuilderTask[];
}

export interface GeneratedAssetWireEvent extends BuilderWireEnvelope {
  type: "asset_batch_started" | "asset_started" | "asset_generated" | "asset_generation_failed" | "asset_batch_completed";
  origin?: "plan" | "build";
  batchId?: string;
  asset?: GeneratedAsset;
  total?: number;
  completed?: number;
  status?: string;
  error?: string;
}

export function isBuilderWireEnvelope(value: unknown): value is BuilderWireEnvelope {
  return Boolean(value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string");
}
