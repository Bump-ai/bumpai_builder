"use client";

import * as React from "react";
import { FileText, Lock, X } from "lucide-react";
import type { PreviewContext } from "@/lib/builder/preview-interactions";
import { LogoMark } from "@/components/brand/logo";
import type { BuilderConnectionStatus, BuilderGenerationPhase, BuilderMode, BuilderPlanState, BuilderRunCard, ChatMessage, SendBuilderMessageInput } from "@/types";
import { Progress } from "@/components/ui/progress";
import { MessageBubble } from "./message-bubble";
import { ThinkingBubble } from "./thinking-bubble";
import { PromptInput, type PromptInputHandle } from "./prompt-input";
import { PreviewContextChips } from "./preview-context-chips";
import { EditsBubble } from "./edits-bubble";
import { ActivityBubble } from "./activity-bubble";
import { readBuilderModelPreference } from "@/lib/builder/model-preference";
import { ConnectorRequestCard } from "./connector-request-card";
import { ProjectSecretCard } from "./project-secret-card";
import { compact } from "@/lib/format";
import { PlanPanel } from "./plan-panel";
import { ApprovedPlanBubble } from "./approved-plan-bubble";
import { GeneratedAssetGallery } from "./generated-asset-gallery";
import { groupBuildAssetMessages } from "@/lib/builder/generated-asset-messages";
import { PLAN_INTRO_QUESTION_ID } from "@/lib/builder/planning-copy";
import type { ProjectDiagnostics } from '@/lib/api/builder';
import { BuildErrorCard } from './build-error-card';
import { RunMessageActions } from './run-message-actions';
import { Markdown } from "@/components/common/markdown";
import { readRunReplyTitle } from "@/lib/builder/run-title";
import { builderApprovalResumeId } from "@/lib/builder/agent-permissions";
import { isShopifyTool, shopifyApprovalSkippedPrompt, shopifyConnectionResumeId } from "@/lib/builder/shopify";
import type { QueuedBuilderEdit } from "@/hooks/use-builder-edit-queue";

export function ChatPanel({
  messages,
  onSend,
  onReplayMessage,
  viewerId,
  legacyAuthorId,
  isLoading = false,
  activeRequestId,
  phase = "idle",
  connectionStatus = "connected",
  onStop,
  creditsRemaining,
  creditsTotal,
  disabledReason,
  planState,
  onPlanAnswers,
  onPlanRevision,
  onPlanApprove,
  onPlanSkip,
  onOpenBuildDetails,
  mode,
  diagnostics,
  onFixBuild,
  runProjectId,
  canManageSecrets = false,
  runCards,
  selectedRunId,
  onOpenRun,
  onOpenLatestPreview,
  onRunRestored,
  canUndoRun = false,
  previewContext,
  onClearPreviewContext,
  queuedEdits,
  onRemoveQueuedEdit,
  onRetryQueuedEdit,
  onAskAboutQueuedText,
}: {
  messages: ChatMessage[];
  onSend: (input: SendBuilderMessageInput) => void | boolean;
  onReplayMessage?: (message: ChatMessage, text: string) => Promise<void>;
  viewerId?: string;
  legacyAuthorId?: string;
  isLoading?: boolean;
  activeRequestId?: string | null;
  phase?: BuilderGenerationPhase;
  connectionStatus?: BuilderConnectionStatus;
  onStop?: () => void;
  creditsRemaining?: number;
  creditsTotal?: number;
  disabledReason?: string | null;
  planState?: BuilderPlanState;
  onPlanAnswers: (answers: Record<string, string>) => void;
  onPlanRevision: (instruction: string) => void;
  onPlanApprove: () => void;
  onPlanSkip: () => void;
  onOpenBuildDetails: () => void;
  mode?: BuilderMode;
  diagnostics?: ProjectDiagnostics | null;
  onFixBuild?: () => void;
  runProjectId?: string;
  canManageSecrets?: boolean;
  runCards?: Record<string, BuilderRunCard>;
  selectedRunId?: string;
  onOpenRun?: (requestId: string, path?: string, preview?: boolean) => void;
  onOpenLatestPreview?: () => void;
  onRunRestored?: () => void;
  canUndoRun?: boolean;
  previewContext?: PreviewContext;
  onClearPreviewContext?: (selector?: string) => void;
  queuedEdits?: QueuedBuilderEdit[];
  onRemoveQueuedEdit?: (id: string) => void;
  onRetryQueuedEdit?: (id: string) => void;
  onAskAboutQueuedText?: (edit: QueuedBuilderEdit) => void;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const promptRef = React.useRef<PromptInputHandle>(null);
  const followsTailRef = React.useRef(true);
  const displayMessages = React.useMemo(
    () => groupBuildAssetMessages(messages.filter(message =>
      message.sender !== "user" || !shopifyConnectionResumeId(message.text)), activeRequestId),
    [messages, activeRequestId],
  );
  const isIntroPlanQuestion = planState?.questions.length === 1 && planState.questions[0]?.id === PLAN_INTRO_QUESTION_ID;
  const firstUserMessageId = displayMessages.find(message => message.sender === "user")?.id;
  const finalReplies = new Map<string, string>();
  const finalActivities = new Map<string, string>();
  const unconfirmedRuns = new Set<string>();
  const lastRunMessages = new Map<string, string>();
  const runFiles = new Map<string, Set<string>>();
  const buildRuns = new Set<string>();
  const securityRuns = new Set<string>();
  const shopifyRuns = new Map<string, { label: string; count?: number; state?: string }>();
  const shopifyApprovals = new Map(displayMessages.flatMap(({ connectorRequest }) =>
    connectorRequest?.kind === 'agent-approval' && isShopifyTool(connectorRequest.tool ?? '') ? [[connectorRequest.id, connectorRequest] as const] : []));
  const continueConnector = (prompt: string) => onSend({ prompt, files: [], mode: "build",
    model: readBuilderModelPreference(), selectedKeyId: window.localStorage.getItem("bumpai_key") || null });
  const runAnswers = new Map<string, { questions: string; answer: string }>();
  let pendingQuestions: string | undefined;
  for (const message of displayMessages) {
    if (message.kind === "clarification") {
      pendingQuestions = message.text;
      continue;
    }
    if (!message.requestId) continue;
    if (!message.isStreaming) lastRunMessages.set(message.requestId, message.id);
    if (message.sender === "user") {
      if (pendingQuestions) {
        runAnswers.set(message.requestId, { questions: pendingQuestions, answer: message.text });
        pendingQuestions = undefined;
      }
      continue;
    }
    if (message.isStreaming) continue;
    if (message.activity?.status === "unknown") unconfirmedRuns.add(message.requestId);
    if (message.kind === "edits" || message.activity?.tool === "build_project") buildRuns.add(message.requestId);
    if (message.activity?.tool === "security_review") securityRuns.add(message.requestId);
    if (message.activity?.timelineDetail?.kind === "shopify") {
      const detail = message.activity.timelineDetail;
      const prior = shopifyRuns.get(message.requestId);
      if (!prior || detail.state === "pending" || detail.presentation === "connected" || detail.count || !prior.count && prior.label !== "Enabled Shopify") {
        shopifyRuns.set(message.requestId, { label: detail.presentation === "connected" ? "Enabled Shopify" : message.activity.timelineLabel || message.activity.label,
          state: detail.state, count: detail.count });
      }
    }
    if (message.kind === "message" && message.text) {
      finalReplies.set(message.requestId, message.id);
    } else if (buildRuns.has(message.requestId) || securityRuns.has(message.requestId) || shopifyRuns.has(message.requestId)) {
      finalActivities.set(message.requestId, message.id);
    }
    if (message.edits?.length) {
      const paths = runFiles.get(message.requestId) ?? new Set<string>();
      for (const edit of message.edits) paths.add(edit.path);
      runFiles.set(message.requestId, paths);
    }
  }

  React.useEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    const last = messages[messages.length - 1];
    if (followsTailRef.current || last?.sender === "user") {
      area.scrollTop = area.scrollHeight;
      followsTailRef.current = true;
    }
  }, [messages, isLoading, planState?.status]);

  const hasCredits = creditsRemaining != null && creditsTotal != null && creditsTotal > 0;
  const hasStreamingMessage = messages.some((message) => message.sender === "ai" && message.isStreaming);
  const isApprovedPlanBuilding = isLoading && (planState?.status === "approved" || planState?.status === "building");
  const approvedPlanAnchorId = React.useMemo(() => {
    if (!planState?.plan || (planState.status !== "approved" && planState.status !== "building")) return null;
    const prompt = planState.prompt.trim();
    const exact = [...messages].reverse().find((message) => message.sender === "user" && message.text.trim() === prompt);
    const acknowledgement = [...messages].reverse().find(
      (message) => message.sender === "ai" && message.text.trim().startsWith("I’ll help you plan "),
    );
    return acknowledgement?.id ?? exact?.id ?? [...messages].reverse().find((message) => message.sender === "user")?.id ?? null;
  }, [messages, planState]);
  const referenceFile = React.useCallback((file: Parameters<PromptInputHandle["referenceFile"]>[0]) => {
    if (disabledReason) return;
    const area = scrollRef.current;
    const scrollTop = area?.scrollTop;
    promptRef.current?.referenceFile(file);
    if (!area || scrollTop == null) return;

    const restoreScroll = () => {
      const behavior = area.style.scrollBehavior;
      area.style.scrollBehavior = "auto";
      area.scrollTop = scrollTop;
      area.style.scrollBehavior = behavior;
    };
    restoreScroll();
    window.requestAnimationFrame(restoreScroll);
  }, [disabledReason]);
  const currentProgress = messages.filter(message =>
    message.requestId === activeRequestId && message.activity?.tool === "run_progress",
  ).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0]?.activity?.label;
  const thinkingText = currentProgress || (
    phase === "preparing" && (connectionStatus === "connecting" || connectionStatus === "authenticating")
      ? "Connecting to Bump…"
      : phase === "preparing" && connectionStatus === "reconnecting"
        ? "Reconnecting to Bump…"
        : phase === "fixing"
      ? "Fixing the build…"
      : phase === "restoring"
        ? "Restoring your checkpoint…"
        : phase === "building"
      ? "Building your website…"
      : phase === "preparing"
        ? "Preparing live preview…"
        : phase === "analyzing"
          ? "Understanding your request…"
        : "Thinking…");

  return (
    <div className="flex size-full flex-col bg-surface-1">
      <div
        ref={scrollRef}
        onCopy={(event) => {
          const selectedText = window.getSelection()?.toString();
          if (!selectedText) return;

          // Keep chat copies portable. Rendered AI Markdown can place HTML on
          // the clipboard, but the Builder composer should receive only the
          // visible text the user selected.
          event.preventDefault();
          event.clipboardData.setData("text/plain", selectedText);
        }}
        onScroll={(event) => {
          const area = event.currentTarget;
          followsTailRef.current = area.scrollHeight - area.scrollTop - area.clientHeight < 90;
        }}
        className="min-h-0 flex-1 cursor-text select-text overflow-y-auto scroll-smooth"
      >
        {messages.length === 0 && !isLoading && !planState ? (
          <div className="grid h-full place-items-center p-6">
            <div className="flex max-w-xs flex-col items-center gap-3 text-center">
              <span className="grid size-12 place-items-center rounded-xl border border-line bg-surface-2 text-fg-subtle">
                <LogoMark size="sm" />
              </span>
              <div className="flex flex-col gap-1">
                <p className="text-base font-semibold text-fg">How can I help you build today?</p>
                <p className="text-sm leading-relaxed text-fg-muted">
                  Describe the website you want and Bump AI will build it with a live preview.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4 p-4">
            {displayMessages.map((message) => {
              const approvalId = message.sender === "user" ? builderApprovalResumeId(message.text) : undefined;
              if (approvalId && shopifyApprovals.has(approvalId)) return null;
              if (message.sender === "user" && message.text === shopifyApprovalSkippedPrompt) return null;
              const requestId = message.requestId;
              const connectorRequest = message.connectorRequest;
              const shopifyRun = requestId ? shopifyRuns.get(requestId) : undefined;
              const savedRun = requestId && runCards && Object.hasOwn(runCards, requestId) ? runCards[requestId] : undefined;
              const runHasCard = Boolean(runProjectId && onOpenRun && requestId && (savedRun ||
                (!activeRequestId?.startsWith("resuming-") && finalActivities.has(requestId) && !unconfirmedRuns.has(requestId))));
              const showRunCard = requestId && runHasCard && requestId !== activeRequestId &&
                (finalReplies.get(requestId) ?? finalActivities.get(requestId) ?? lastRunMessages.get(requestId)) === message.id;
              const answers = requestId ? runAnswers.get(requestId) : undefined;
              const paths = requestId ? runFiles.get(requestId) : undefined;
              const replyTitle = showRunCard && message.kind === "message" ? readRunReplyTitle(message.text) : undefined;
              const savedSource = savedRun?.savedSource ?? (requestId ? buildRuns.has(requestId) : false);
              const canReplay = onReplayMessage && message.sender === "user" && message.id !== firstUserMessageId && requestId && !message.replayRestricted &&
                viewerId && (message.authorId ?? legacyAuthorId) === viewerId;
              const planGalleryIsAlreadyInBubble = message.kind === "generated-assets" && Boolean(
                planState?.plan && (
                  message.generatedAssetBatch?.id === planState.assetBatch?.id ||
                  message.generatedAssets?.some((asset) => asset.origin === "plan")
                ),
              );
              const isRunProgress = message.activity?.tool?.startsWith("run_");
              const isGrouped = message.kind === "edits" ||
                message.activity?.timelineDetail?.kind === "shopify" ||
                ((message.activity?.tool === "build_project" || message.activity?.tool === "publish_internal") &&
                  message.activity?.status !== "failed");
              const rendered = planGalleryIsAlreadyInBubble || isRunProgress || message.activity?.tool === "security_review" ||
                (connectorRequest && shopifyApprovals.has(connectorRequest.id)) ||
                (isGrouped && (runHasCard || (onOpenRun && requestId && requestId === activeRequestId)))
                ? null
                : message.kind === "connector-request" ? runProjectId && connectorRequest && <ConnectorRequestCard projectId={runProjectId} request={connectorRequest} disabled={isLoading || Boolean(disabledReason)} onContinue={continueConnector} /> : message.kind === "project-secret-request"
                ? runProjectId && message.secretRequest && <ProjectSecretCard projectId={runProjectId} request={message.secretRequest} canManage={canManageSecrets} />
                : message.kind === "clarification"
                ? <div className="rounded-xl border border-line bg-surface-1 p-3 text-sm">
                    <p className="mb-2 font-medium text-fg">A few details before I build</p>
                    <Markdown content={message.text} />
                    <p className="mt-2 text-xs text-fg-muted">Reply below to continue building.</p>
                  </div>
                : message.kind === "edits"
                ? <EditsBubble message={message} onOpenFile={message.requestId && onOpenRun
                    ? path => onOpenRun(message.requestId!, path) : undefined} />
                : message.kind === "activity" && message.activity
                  ? <ActivityBubble activity={message.activity} />
                  : message.kind === "generated-assets"
                    ? <GeneratedAssetGallery assets={message.generatedAssets} batch={message.generatedAssetBatch} />
                  : <MessageBubble message={replyTitle && (!savedRun || savedRun.title === replyTitle.title) ? { ...message, text: replyTitle.body } : message}
                      onReference={referenceFile} replayDisabled={isLoading || Boolean(disabledReason)}
                      onReplay={canReplay ? text => onReplayMessage(message, text) : undefined} />;
              return (
                <React.Fragment key={message.id}>
                  {message.sender === "user" && rendered}
                  {showRunCard && runProjectId && onOpenRun && (
                      <RunMessageActions projectId={runProjectId} requestId={requestId}
                        title={savedRun?.title ?? shopifyRun?.label ?? replyTitle?.title ?? (securityRuns.has(requestId) ? "Reviewed selected security findings" : "Updated the app")}
                        shopifySummary={shopifyRun && !savedSource && !paths?.size ? shopifyRun : undefined}
                        fileCount={savedRun?.fileCount ?? paths?.size} answers={answers}
                        text={message.sender === "ai" && message.kind === "message" ? (replyTitle?.body || message.text) : ""} canUndo={canUndoRun && savedSource && !isLoading} detailsOpen={selectedRunId === requestId}
                        onDetails={() => onOpenRun(requestId)}
                        savedSource={savedSource} onPreview={savedSource ? () => onOpenRun(requestId, undefined, true) : onOpenLatestPreview} onRestored={onRunRestored}>
                        {message.sender !== "user" && rendered}
                      </RunMessageActions>
                    )}
                  {!showRunCard && message.sender !== "user" && rendered}
                  {message.id === approvedPlanAnchorId && planState?.plan && (
                    <ApprovedPlanBubble planState={planState} isBuilding={isLoading} onOpenDetails={onOpenBuildDetails} />
                  )}
                </React.Fragment>
              );
            })}
            {isLoading && (activeRequestId || !hasStreamingMessage) && <ThinkingBubble text={thinkingText}
              expanded={Boolean(activeRequestId && selectedRunId === activeRequestId)}
              onDetails={activeRequestId && onOpenRun ? () => onOpenRun(activeRequestId) : undefined} />}
            {planState?.status === "questions" && (
              <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-xl border border-brand/40 bg-brand/5 px-4 py-3 text-sm font-medium text-fg shadow-[0_0_0_1px_hsl(var(--brand)/0.08)]">
                <span aria-hidden className="size-2 rounded-full bg-brand motion-safe:animate-pulse" />
                <span>{isIntroPlanQuestion ? "Waiting for your answer" : "Waiting for your answers"}</span>
              </div>
            )}
            {planState?.status === "generating" && (
              <div role="status" className="flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm text-fg-muted">
                <LogoMark size="sm" className="animate-pulse text-brand" />
                <span>
                  {planState.plan
                    ? "Applying your requested plan change"
                    : Object.keys(planState.answers).length > 0
                      ? isIntroPlanQuestion
                        ? "Reading and understanding your answer"
                        : "Reading and understanding your answers"
                      : "Preparing planning questions"}
                </span>
              </div>
            )}
            {planState?.status === "plan" && (
              <PlanApprovalCard
                planState={planState}
                isLoading={isLoading}
                onReview={onOpenBuildDetails}
                onApprove={onPlanApprove}
                onSkip={onPlanSkip}
              />
            )}
          </div>
        )}
      </div>

      {!isLoading && diagnostics?.status === 'error' && onFixBuild ? <BuildErrorCard diagnostics={diagnostics} onFix={onFixBuild} disabled={Boolean(disabledReason)} /> : null}
      {hasCredits && (
        <div className="flex flex-col gap-1.5 border-t border-line px-4 py-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-fg-subtle">Credits</span>
            <span className="tabular font-medium text-fg">
              {compact(creditsRemaining!)} <span className="text-fg-subtle">/ {compact(creditsTotal!)}</span>
            </span>
          </div>
          <Progress value={Math.max(0, Math.min(100, Math.round((creditsRemaining! / creditsTotal!) * 100)))} />
        </div>
      )}

      {disabledReason && (
        <div className="mx-3 mt-3 flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />
          <span>{disabledReason}</span>
        </div>
      )}
      {planState?.status === "questions" ? (
        <PlanPanel
          planState={planState}
          isLoading={isLoading}
          onSubmitAnswers={onPlanAnswers}
          onRevise={onPlanRevision}
          onApprove={onPlanApprove}
          onSkip={onPlanSkip}
        />
      ) : null}
      {Boolean(queuedEdits?.length) && <div aria-label="Edit queue" role="list" className="max-h-36 space-y-1 overflow-auto px-3 pb-2">
        {queuedEdits?.map(edit => <div role="listitem" key={edit.id} className="rounded-md border border-line bg-surface-2 px-2 py-1.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-fg">{edit.kind === "chat" ? edit.input.prompt.split("\n", 1)[0] :
              edit.drafts.length === 1 ? edit.drafts[0].after || "Remove preview text" : edit.drafts.length + " text changes"}</span>
            <span className="text-fg-muted">{edit.status === "waiting" ? "Queued" : edit.status === "running" ? "Applying…" : "Failed"}</span>
            {edit.status === "failed" && <button type="button" className="text-brand-text" onClick={() => onRetryQueuedEdit?.(edit.id)}>Retry</button>}
            {edit.status === "failed" && edit.kind === "text" && <button type="button" className="text-brand-text" onClick={() => onAskAboutQueuedText?.(edit)}>Ask Bump</button>}
            {edit.status !== "running" && <button type="button" aria-label="Remove queued edit" onClick={() => onRemoveQueuedEdit?.(edit.id)}><X className="size-3.5" /></button>}
          </div>
          {edit.error && <p role="alert" className="pt-1 text-danger-text">{edit.error}</p>}
        </div>)}
      </div>}
      {runProjectId && shopifyApprovals.size > 0 && (
        <div aria-label="Shopify approvals" className="max-h-[55dvh] shrink-0 space-y-2 overflow-y-auto px-3 pb-2 empty:hidden">
          {[...shopifyApprovals.values()].map(request => <ConnectorRequestCard key={request.id} projectId={runProjectId}
            request={request} disabled={isLoading || Boolean(disabledReason)} onContinue={continueConnector} />)}
        </div>
      )}
      <PromptInput
        ref={promptRef}
        onSend={onSend}
        isLoading={isLoading}
        onStop={onStop}
        queueWhileBusy={Boolean(queuedEdits)}
        disabled={Boolean(disabledReason)}
        loadingLabel={isApprovedPlanBuilding ? "Building your approved plan…" : undefined}
        syncedMode={mode}
        hasActivePlan={Boolean(planState && ["questions", "generating", "plan"].includes(planState.status))}
        hasReadyPlan={planState?.status === "plan"}
        onApprovePlan={onPlanApprove}
        onSkipPlan={onPlanSkip}
        canSendWithoutPrompt={Boolean(previewContext?.commentThread)}
        contextPending={previewContext?.drawing?.pending}
        placeholder={previewContext?.commentThread ? "Send this thread to Bump…" :
          previewContext?.elements.length ? "Ask Bump to modify the selected elements…" :
            previewContext?.drawing?.count ? "Describe what to change in the annotated area…" : undefined}
        contextChips={previewContext ? (
          <PreviewContextChips context={previewContext} onRemove={onClearPreviewContext} className="px-2.5 pt-2" />
        ) : null}
      />
    </div>
  );
}

function PlanApprovalCard({
  planState,
  isLoading,
  onReview,
  onApprove,
  onSkip,
}: {
  planState: BuilderPlanState;
  isLoading: boolean;
  onReview: () => void;
  onApprove: () => void;
  onSkip: () => void;
}) {
  const answerCount = planState.questions.reduce(
    (count, question) => count + (planState.answers[question.id] ? 1 : 0),
    0,
  );

  return (
    <section aria-label="Plan ready for approval" className="w-full overflow-hidden rounded-2xl border border-line bg-surface-1 shadow-card">
      <button type="button" onClick={onReview} className="block w-full px-4 py-3 text-left transition-colors hover:bg-surface-2">
        <span className="block text-sm font-semibold text-fg">Plan ready</span>
        <span className="mt-1 block text-xs leading-relaxed text-fg-muted">Review the implementation plan before Bump AI starts building.</span>
      </button>
      <button type="button" onClick={onReview} className="mx-3 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2.5 text-left transition-colors hover:border-brand/50">
        <FileText className="size-4 shrink-0 text-fg-subtle" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">Plan</span>
        <span className="shrink-0 text-xs text-fg-subtle">{answerCount} answers</span>
      </button>
      {(planState.generatedAssets?.length || planState.assetBatch) ? (
        <div className="border-y border-line p-2">
          <GeneratedAssetGallery assets={planState.generatedAssets} batch={planState.assetBatch} onOpenDetails={onReview} />
        </div>
      ) : null}
      <div className="mt-3 flex items-center justify-end gap-2 border-t border-line px-3 py-2.5">
        <button type="button" onClick={onReview} className="rounded-lg px-3 py-2 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg">Review</button>
        <button type="button" onClick={onSkip} disabled={isLoading} className="rounded-lg px-3 py-2 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40">Skip</button>
        <button type="button" onClick={onApprove} disabled={isLoading} className="rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-brand-fg disabled:opacity-40">Approve</button>
      </div>
    </section>
  );
}
