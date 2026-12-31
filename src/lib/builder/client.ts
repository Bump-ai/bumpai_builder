import type {
  BuilderActivity,
  BuilderConversationSnapshot,
  BuilderFileEdit,
  BuilderPreviewSnapshot,
  BuilderVirtualFile,
  ChatAttachment,
  ChatMessage,
  SendBuilderMessageInput,
} from "@/types";

export type BuilderClientEvent =
  | { type: "snapshot"; snapshot: BuilderConversationSnapshot }
  | { type: "generation.started"; requestId: string; message: ChatMessage; references: ChatAttachment[] }
  | { type: "activity.updated"; requestId: string; activity: BuilderActivity }
  | { type: "assistant.delta"; requestId: string; messageId: string; delta: string }
  | { type: "file.changed"; requestId: string; edit: BuilderFileEdit; file: BuilderVirtualFile | null }
  | { type: "preview.updated"; requestId: string; preview: BuilderPreviewSnapshot }
  | { type: "generation.completed"; requestId: string }
  | { type: "generation.failed"; requestId: string; error: string }
  | { type: "generation.cancelled"; requestId: string };

export type BuilderClientListener = (event: BuilderClientEvent) => void;

/**
 * Builder Chat's backend boundary. The temporary mock and the future real
 * WebSocket adapter implement the same surface, so components never depend on
 * timers, mock scenarios, or raw socket messages.
 */
export interface BuilderClient {
  getSnapshot(): BuilderConversationSnapshot;
  subscribe(listener: BuilderClientListener): () => void;
  generate(input: SendBuilderMessageInput): string;
  submitPlanAnswers(answers: Record<string, string>): void;
  revisePlan(instruction: string): void;
  approvePlan(): void;
  skipPlan(): void;
  cancel(): void;
  startPreview?(): boolean;
  clearConversation(): void;
  dispose(): void;
}

