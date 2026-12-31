import type {
  BuilderActivity,
  BuilderConversationSnapshot,
  BuilderPreviewSnapshot,
  BuilderVirtualFile,
  ChatAttachment,
  ChatMessage,
  SendBuilderMessageInput,
} from "@/types";
import type { BuilderClient, BuilderClientEvent, BuilderClientListener } from "./client";
import { emptyMockSnapshot, loadMockSnapshot, saveMockSnapshot } from "./mock-store";
import { applyPlannedChanges, planMockGeneration, shouldMockFailure } from "./mock-scenarios";
import { isConversationalPlanOpener, needsPlanIntroQuestion, PLAN_INTRO_QUESTION_ID, PLAN_INTRO_SKIP, planIntroGreeting, planIntroSkippedReply, planVagueBuildReply } from "./planning-copy";

const now = () => new Date().toISOString();
const id = (prefix: string) =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `${prefix}-${crypto.randomUUID()}`
    : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

function chunkText(text: string): string[] {
  const words = text.split(/(\s+)/).filter(Boolean);
  const chunks: string[] = [];
  for (let index = 0; index < words.length; index += 3) chunks.push(words.slice(index, index + 3).join(""));
  return chunks;
}

function uniqueReferences(current: ChatAttachment[], incoming: ChatAttachment[]): ChatAttachment[] {
  const byId = new Map(current.map((file) => [file.id, { ...file, isReference: true }]));
  for (const file of incoming) {
    if ((file.type ?? file.mimeType ?? "").startsWith("image/") && file.isReference) {
      byId.set(file.id, { ...file, isReference: true });
    }
  }
  return [...byId.values()];
}

export class MockBuilderClient implements BuilderClient {
  private snapshot: BuilderConversationSnapshot;
  private readonly listeners = new Set<BuilderClientListener>();
  private controller: AbortController | null = null;

  constructor(private readonly projectId: string) {
    this.snapshot = typeof window === "undefined" ? emptyMockSnapshot(projectId) : loadMockSnapshot(projectId);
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
    if (this.controller) return this.snapshot.activeRequestId ?? "";

    const requestId = id("req");
    const userMessage: ChatMessage = {
      id: id("msg"),
      sender: "user",
      text: input.prompt,
      files: input.files.map((file) => ({
        ...file,
        isReference: file.isReference === true,
      })),
      timestamp: now(),
      kind: "message",
      requestId,
    };
    const references = uniqueReferences(this.snapshot.references, input.files);
    this.snapshot = {
      ...this.snapshot,
      messages: [...this.snapshot.messages, userMessage],
      references,
      activeRequestId: requestId,
      phase: "analyzing",
      error: null,
      updatedAt: now(),
    };
    if ((input.mode ?? "build") === "plan") {
      const intro = needsPlanIntroQuestion(input.prompt);
      this.snapshot = {
        ...this.snapshot,
        messages: intro ? [...this.snapshot.messages, { id: id("msg"), sender: "ai", text: isConversationalPlanOpener(input.prompt) ? planIntroGreeting() : planVagueBuildReply, timestamp: now(), kind: "message", requestId }] : this.snapshot.messages,
        activeRequestId: null,
        phase: "idle",
        mode: "plan",
        planState: {
          status: "questions",
          prompt: input.prompt,
          questions: intro ? [{ id: PLAN_INTRO_QUESTION_ID, question: "What would you like to build?", options: [
            { id: "landing-site", label: "Landing or marketing site" },
            { id: "web-app", label: "Web app with features" },
            { id: "commerce-booking", label: "E-commerce or booking" },
            { id: "something-else", label: "Something else" },
          ], allowCustom: true }] : [
            { id: "scope", question: "What should the first version include?", options: [{ id: "mvp", label: "A focused MVP" }, { id: "full", label: "Several complete pages" }], allowCustom: true },
            { id: "visual", question: "Which visual direction fits best?", options: [{ id: "minimal", label: "Modern and minimal" }, { id: "bold", label: "Bold and expressive" }], allowCustom: true },
            { id: "content", question: "What content should the experience use?", options: [{ id: "demo", label: "Realistic demo content" }, { id: "user", label: "User-provided content" }], allowCustom: true },
            { id: "pages", question: "How many pages should it have?", options: [{ id: "one", label: "One page" }, { id: "few", label: "A few pages" }], allowCustom: true },
          ],
          answers: {},
          plan: null,
          revision: 0,
        },
      };
      this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
      return requestId;
    }
    this.persistAndEmit({ type: "generation.started", requestId, message: userMessage, references });

    this.controller = new AbortController();
    void this.run(requestId, input, this.controller.signal);
    return requestId;
  }

  submitPlanAnswers(answers: Record<string, string>): void {
    if (this.snapshot.planState?.questions[0]?.id === PLAN_INTRO_QUESTION_ID) {
      if (answers[PLAN_INTRO_QUESTION_ID] === PLAN_INTRO_SKIP) {
        this.snapshot = { ...this.snapshot, planState: undefined, activeRequestId: null, mode: "plan", phase: "idle", messages: [...this.snapshot.messages, { id: id("msg"), sender: "ai", text: planIntroSkippedReply, timestamp: now(), kind: "message" }] };
      } else {
        this.snapshot = { ...this.snapshot, planState: { ...this.snapshot.planState, prompt: answers[PLAN_INTRO_QUESTION_ID], answers, questions: [
          { id: "scope", question: "What should the first version include?", options: [{ id: "mvp", label: "A focused MVP" }, { id: "full", label: "Several complete pages" }], allowCustom: true },
          { id: "composition", question: "What layout best fits this idea?", options: [{ id: "task", label: "Task-first" }, { id: "editorial", label: "Editorial" }], allowCustom: true },
          { id: "pages", question: "How many pages should it have?", options: [{ id: "one", label: "One page" }, { id: "few", label: "A few pages" }], allowCustom: true },
          { id: "content", question: "What content should it use?", options: [{ id: "demo", label: "Realistic demo content" }, { id: "user", label: "User-provided content" }], allowCustom: true },
        ] }, activeRequestId: null, mode: "plan", phase: "idle" };
      }
      this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
      return;
    }
    this.snapshot = { ...this.snapshot, planState: { ...(this.snapshot.planState || { status: "questions", prompt: "", questions: [], plan: null, revision: 0 }), status: "plan", answers, plan: this.snapshot.planState?.plan || "# Implementation plan\n\n## Goal\nBuild the requested app.\n\n## Next steps\n- Confirm the routes and visual direction.\n- Implement the primary user flow.\n- Verify responsive and accessible states.", revision: (this.snapshot.planState?.revision || 0) + 1 }, activeRequestId: null, mode: "plan", phase: "idle" };
    this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
  }

  revisePlan(instruction: string): void {
    const current = this.snapshot.planState;
    if (!current?.plan) return;
    this.snapshot = { ...this.snapshot, planState: { ...current, plan: `${current.plan}\n\n> Revision requested: ${instruction}`, revision: current.revision + 1 } };
    this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
  }

  approvePlan(): void {
    if (!this.snapshot.planState?.plan) return;
    this.snapshot = { ...this.snapshot, planState: { ...this.snapshot.planState, status: "approved" }, mode: "build" };
    this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
  }

  skipPlan(): void {
    if (!this.snapshot.planState) return;
    this.snapshot = {
      ...this.snapshot,
      planState: undefined,
      mode: "plan",
      activeRequestId: null,
      phase: this.snapshot.hasSuccessfulBuild ? "ready" : "idle",
    };
    this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
  }

  cancel(): void {
    const requestId = this.snapshot.activeRequestId;
    if (!requestId || !this.controller) return;
    this.controller.abort();
    this.controller = null;
    this.snapshot = {
      ...this.snapshot,
      activeRequestId: null,
      phase: "cancelled",
      messages: this.snapshot.messages.map((message) => ({
        ...message,
        isStreaming: false,
        activity:
          message.requestId === requestId && message.activity?.status === "running"
            ? { ...message.activity, status: "cancelled", detail: "Stopped by user" }
            : message.activity,
      })),
      updatedAt: now(),
    };
    this.persistAndEmit({ type: "generation.cancelled", requestId });
  }

  clearConversation(): void {
    this.controller?.abort();
    this.controller = null;
    this.snapshot = {
      ...this.snapshot,
      messages: [],
      references: [],
      phase: this.snapshot.preview ? "ready" : "idle",
      activeRequestId: null,
      error: null,
      updatedAt: now(),
    };
    this.persistAndEmit({ type: "snapshot", snapshot: this.getSnapshot() });
  }

  dispose(): void {
    this.controller?.abort();
    this.controller = null;
    this.listeners.clear();
  }

  private async run(requestId: string, input: SendBuilderMessageInput, signal: AbortSignal) {
    const plan = planMockGeneration(
      input,
      this.snapshot.files,
      this.snapshot.preview?.html ?? null,
      this.snapshot.references,
    );
    const assistantId = id("msg");

    try {
      await this.activity(requestId, "analyze", "Understanding your request", "Planning the best structure and visual direction", 8, "running", signal);
      await this.stream(requestId, assistantId, plan.opening, signal);
      await this.activity(requestId, "analyze", "Understanding your request", "Plan ready", 18, "completed", signal);

      if (plan.referenceOnly) {
        await this.stream(requestId, assistantId, `\n\n${plan.closing}`, signal);
        this.snapshot = {
          ...this.snapshot,
          activeRequestId: null,
          phase: this.snapshot.preview ? "ready" : "idle",
          error: null,
          messages: this.snapshot.messages.map((message) =>
            message.id === assistantId ? { ...message, isStreaming: false } : message,
          ),
          updatedAt: now(),
        };
        this.controller = null;
        this.persistAndEmit({ type: "generation.completed", requestId });
        return;
      }

      if (shouldMockFailure(input.prompt)) {
        await this.activity(requestId, "build", "Building the project", "The mock compiler found an intentional test error", 52, "failed", signal, "run_build");
        throw new Error("Mock build failed as requested. Your previous preview is still available.");
      }

      const nextFiles = applyPlannedChanges(this.snapshot.files, plan.changes);
      for (let index = 0; index < plan.changes.length; index += 1) {
        const change = plan.changes[index];
        const progress = 24 + Math.round(((index + 1) / plan.changes.length) * 48);
        await this.activity(
          requestId,
          "files",
          plan.isInitialBuild ? "Creating project files" : "Applying file changes",
          change.path,
          progress,
          "running",
          signal,
          change.action === "create" ? "create_file" : "replace_in_file",
        );
        await wait(plan.isInitialBuild ? 150 : 220, signal);
        const file = nextFiles.find((candidate) => candidate.path === change.path) as BuilderVirtualFile;
        this.snapshot = {
          ...this.snapshot,
          files: this.upsertVirtualFile(this.snapshot.files, file),
          messages: this.upsertEditsMessage(this.snapshot.messages, requestId, change.path, change.action),
          phase: "generating",
          updatedAt: now(),
        };
        this.persistAndEmit({
          type: "file.changed",
          requestId,
          edit: { path: change.path, action: change.action },
          file,
        });

        // Follow-up requests feel immediate: update the running preview as soon
        // as their first targeted file edit completes.
        if (!plan.isInitialBuild && index === 0) this.publishPreview(requestId, plan.previewHtml);
      }
      await this.activity(requestId, "files", plan.isInitialBuild ? "Creating project files" : "Applying file changes", `${plan.changes.length} file${plan.changes.length === 1 ? "" : "s"} updated`, 74, "completed", signal, "write_files");

      await this.activity(requestId, "build", "Building the project", "Compiling the latest changes", 82, "running", signal, "run_build");
      this.snapshot = { ...this.snapshot, phase: "building" };
      await wait(500, signal);
      await this.activity(requestId, "build", "Building the project", "Build completed successfully", 91, "completed", signal, "run_build");

      await this.activity(requestId, "preview", "Preparing live preview", "Refreshing the browser preview", 96, "running", signal, "update_preview");
      this.snapshot = { ...this.snapshot, phase: "preparing" };
      await wait(350, signal);
      this.publishPreview(requestId, plan.previewHtml);
      await this.activity(requestId, "preview", "Preparing live preview", "Preview is live", 100, "completed", signal, "update_preview");
      await this.stream(requestId, assistantId, `\n\n${plan.closing}`, signal);

      this.snapshot = {
        ...this.snapshot,
        activeRequestId: null,
        phase: "ready",
        error: null,
        messages: this.snapshot.messages.map((message) =>
          message.id === assistantId ? { ...message, isStreaming: false } : message,
        ),
        updatedAt: now(),
      };
      this.controller = null;
      this.persistAndEmit({ type: "generation.completed", requestId });
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : "The mock generation failed.";
      this.controller = null;
      this.snapshot = {
        ...this.snapshot,
        activeRequestId: null,
        phase: "failed",
        error: message,
        messages: [
          ...this.snapshot.messages.map((item) => (item.id === assistantId ? { ...item, isStreaming: false } : item)),
          { id: id("error"), sender: "ai", text: message, timestamp: now(), kind: "error", requestId },
        ],
        updatedAt: now(),
      };
      this.persistAndEmit({ type: "generation.failed", requestId, error: message });
    }
  }

  private async stream(requestId: string, messageId: string, text: string, signal: AbortSignal) {
    for (const delta of chunkText(text)) {
      await wait(45, signal);
      const index = this.snapshot.messages.findIndex((message) => message.id === messageId);
      if (index === -1) {
        this.snapshot = {
          ...this.snapshot,
          messages: [
            ...this.snapshot.messages,
            { id: messageId, sender: "ai", text: delta, timestamp: now(), kind: "message", requestId, isStreaming: true },
          ],
          phase: "generating",
          updatedAt: now(),
        };
      } else {
        const messages = [...this.snapshot.messages];
        messages[index] = { ...messages[index], text: messages[index].text + delta, isStreaming: true };
        this.snapshot = { ...this.snapshot, messages, phase: "generating", updatedAt: now() };
      }
      this.persistAndEmit({ type: "assistant.delta", requestId, messageId, delta });
    }
  }

  private async activity(
    requestId: string,
    activityId: string,
    label: string,
    detail: string,
    progress: number,
    status: BuilderActivity["status"],
    signal: AbortSignal,
    tool?: string,
  ) {
    const activity: BuilderActivity = { id: activityId, label, detail, progress, status, tool };
    const messageId = `activity-${requestId}-${activityId}`;
    const current = this.snapshot.messages.findIndex((message) => message.id === messageId);
    const message: ChatMessage = {
      id: messageId,
      sender: "ai",
      text: "",
      timestamp: now(),
      kind: "activity",
      requestId,
      activity,
    };
    const messages = [...this.snapshot.messages];
    if (current === -1) messages.push(message);
    else messages[current] = { ...messages[current], activity };
    this.snapshot = { ...this.snapshot, messages, updatedAt: now() };
    this.persistAndEmit({ type: "activity.updated", requestId, activity });
    await wait(120, signal);
  }

  private publishPreview(requestId: string, html: string) {
    const preview: BuilderPreviewSnapshot = {
      html,
      routes: ["/"],
      version: (this.snapshot.preview?.version ?? 0) + 1,
      updatedAt: now(),
    };
    this.snapshot = { ...this.snapshot, preview, updatedAt: now() };
    this.persistAndEmit({ type: "preview.updated", requestId, preview });
  }

  private upsertVirtualFile(files: BuilderVirtualFile[], next: BuilderVirtualFile): BuilderVirtualFile[] {
    return [...files.filter((file) => file.path !== next.path), next];
  }

  private upsertEditsMessage(
    messages: ChatMessage[],
    requestId: string,
    path: string,
    action: "create" | "edit" | "delete",
  ): ChatMessage[] {
    const messageId = `edits-${requestId}`;
    const current = messages.findIndex((message) => message.id === messageId);
    const previous = current === -1 ? [] : messages[current].edits ?? [];
    const edits = [{ path, action }, ...previous.filter((edit) => edit.path !== path)];
    const next: ChatMessage = {
      id: messageId,
      sender: "ai",
      text: "",
      timestamp: now(),
      kind: "edits",
      requestId,
      edits,
    };
    if (current === -1) return [...messages, next];
    const updated = [...messages];
    updated[current] = next;
    return updated;
  }

  private persistAndEmit(event: BuilderClientEvent) {
    saveMockSnapshot(this.snapshot);
    for (const listener of this.listeners) listener(event);
  }
}
