"use client";

import * as React from "react";
import { ArrowUp, Check, ChevronLeft, ChevronRight, Lightbulb } from "lucide-react";
import { LogoMark } from "@/components/brand/logo";
import { PlanMarkdown } from "@/components/builder/plan-markdown";
import { GeneratedAssetGallery } from "@/components/builder/chat/generated-asset-gallery";
import type { BuilderPlanState } from "@/types";
import { PLAN_INTRO_QUESTION_ID, PLAN_INTRO_SKIP } from "@/lib/builder/planning-copy";

export function PlanPanel({
  planState,
  isLoading = false,
  onSubmitAnswers,
  onRevise,
  onApprove,
  onSkip,
  variant = "chat",
}: {
  planState?: BuilderPlanState;
  isLoading?: boolean;
  onSubmitAnswers: (answers: Record<string, string>) => void;
  onRevise: (instruction: string) => void;
  onApprove: () => void;
  onSkip: () => void;
  variant?: "chat" | "preview";
}) {
  const [index, setIndex] = React.useState(0);
  const [answers, setAnswers] = React.useState<Record<string, string>>(planState?.answers ?? {});
  const [custom, setCustom] = React.useState("");
  const [selectedText, setSelectedText] = React.useState("");
  const [selectionRects, setSelectionRects] = React.useState<Array<{ top: number; left: number; width: number; height: number }>>([]);
  const [selectionEditor, setSelectionEditor] = React.useState<{
    top: number;
    left: number;
    placement: "above" | "below";
  } | null>(null);
  const [selectionRevision, setSelectionRevision] = React.useState("");
  const revisionInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setAnswers(planState?.answers ?? {});
    setIndex(0);
    setSelectedText("");
    setSelectionRects([]);
    setSelectionEditor(null);
    setSelectionRevision("");
  }, [planState?.answers, planState?.revision, planState?.status]);

  if (!planState || planState.status === "idle") return null;

  const preview = variant === "preview";

  if (planState.status === "generating") {
    return (
      <div className={preview ? "grid size-full place-items-center bg-surface-1 p-8 text-center" : "mx-3 my-3 rounded-xl border border-brand/30 bg-brand/5 p-4 text-sm text-fg-muted"}>
        <div className={preview ? "flex max-w-md flex-col items-center gap-4" : ""}>
          {preview ? <LogoMark size="lg" className="animate-pulse text-brand" /> : null}
          <div className={preview ? "flex items-center gap-2 text-2xl font-bold tracking-tight text-fg" : "flex items-center gap-2 font-medium text-fg"}>{preview ? "Big things loading" : "Preparing your plan…"}</div>
          <p className="mt-2 text-sm text-fg-muted">{preview ? "Your idea is taking shape." : "Bump AI is thinking through the requirements. No project files or runner are changed during planning."}</p>
        </div>
      </div>
    );
  }

  if (planState.status === "questions") {
    if (preview) {
      const isIntroQuestion = planState.questions.length === 1 && planState.questions[0]?.id === PLAN_INTRO_QUESTION_ID;
      return (
      <div data-plan-surface="preview-waiting" className="grid size-full place-items-center bg-surface-1 p-8 text-center">
          <div className="flex max-w-md flex-col items-center gap-3">
            <Lightbulb className="size-10 text-brand" />
            <div className="font-medium text-fg">{isIntroQuestion ? "Waiting for your answer" : "Waiting for your answers"}</div>
            <p className="text-sm text-fg-muted">{isIntroQuestion
              ? "Answer the first planning question in chat. Follow-up questions will appear next."
              : "Answer the planning questions in chat. Your detailed plan will appear here when they are submitted."}</p>
          </div>
        </div>
      );
    }
    const question = planState.questions[index];
    if (!question) return null;
    const isIntroQuestion = question.id === PLAN_INTRO_QUESTION_ID;
    const selected = answers[question.id] || "";
    const isLast = index === planState.questions.length - 1;
    const choose = (value: string) => {
      setAnswers((current) => ({ ...current, [question.id]: value }));
      if (value !== "custom") setCustom("");
    };
    const next = () => {
      const nextAnswers = { ...answers, [question.id]: selected === "custom" ? custom.trim() : selected };
      setAnswers(nextAnswers);
      if (isLast) onSubmitAnswers(nextAnswers);
      else setIndex((current) => current + 1);
    };
    return (
      <div data-plan-surface={preview ? "preview-questions" : "chat-questions"} className={preview ? "flex size-full flex-col overflow-hidden bg-surface-1" : "mx-3 my-3 overflow-hidden rounded-xl border border-line bg-surface-2"}>
        <div className="border-b border-line px-4 py-3">
          <div className="flex items-center justify-between text-xs text-fg-subtle"><span>Plan mode · Question {index + 1} of {planState.questions.length}</span><Lightbulb className="size-4 text-brand" /></div>
          <h3 className="mt-2 text-sm font-semibold text-fg">{question.question}</h3>
        </div>
        <div className={preview ? "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3 overflow-y-auto p-6" : "flex flex-col gap-2 p-3"}>
          {question.options.map((option) => (
            <label key={option.id} className="flex cursor-pointer gap-3 rounded-lg border border-line px-3 py-2.5 transition-colors hover:border-brand/60">
              <input type="radio" name={`plan-${question.id}`} checked={selected === option.id} onChange={() => choose(option.id)} className="mt-1 accent-[hsl(var(--brand))]" />
              <span><span className="block text-sm font-medium text-fg">{option.label}</span>{option.description && <span className="block text-xs leading-relaxed text-fg-muted">{option.description}</span>}</span>
            </label>
          ))}
          {question.allowCustom && (
            <input value={selected === "custom" ? custom : ""} onChange={(event) => { setCustom(event.target.value); choose("custom"); }} placeholder="Write your own…" className="rounded-lg border border-line bg-field px-3 py-2 text-sm text-fg outline-none focus:border-brand" />
          )}
        </div>
        <div className={preview ? "mx-auto flex w-full max-w-2xl items-center justify-between border-t border-line px-6 py-3" : "flex items-center justify-between border-t border-line px-3 py-2"}>
          {isIntroQuestion
            ? <button type="button" onClick={() => onSubmitAnswers({ [PLAN_INTRO_QUESTION_ID]: PLAN_INTRO_SKIP })} disabled={isLoading} className="rounded-md px-2 py-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:opacity-40">Skip</button>
            : <button type="button" onClick={() => setIndex((current) => Math.max(0, current - 1))} disabled={index === 0} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-fg-muted disabled:opacity-40"><ChevronLeft className="size-3.5" />Back</button>}
          <button type="button" onClick={next} disabled={isLoading || (!selected && !custom.trim()) || (selected === "custom" && !custom.trim())} className="inline-flex items-center gap-1 rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-brand-fg disabled:opacity-40">{isIntroQuestion ? "Continue" : isLast ? "Submit" : "Next"}<ChevronRight className="size-3.5" /></button>
        </div>
      </div>
    );
  }

  if (!planState.plan) return null;
  const captureSelection = () => {
    const selection = window.getSelection();
    const text = selection?.toString().trim() || "";
    const content = document.querySelector<HTMLElement>("[data-plan-content]");
    if (!selection || selection.isCollapsed || !selection.rangeCount || !text || !content) return;
    const range = selection.getRangeAt(0);
    if (!content.contains(range.commonAncestorContainer)) return;
    const rect = range.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const editorWidth = Math.min(360, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - editorWidth - 12, rect.left + (rect.width / 2) - (editorWidth / 2)));
    const above = rect.top > 112;
    setSelectionRects(Array.from(range.getClientRects()).map((item) => ({
      top: item.top - contentRect.top + content.scrollTop,
      left: item.left - contentRect.left + content.scrollLeft,
      width: item.width,
      height: item.height,
    })));
    setSelectedText(text);
    setSelectionEditor({ top: above ? rect.top - 8 : rect.bottom + 8, left, placement: above ? "above" : "below" });
    window.requestAnimationFrame(() => revisionInputRef.current?.focus());
  };
  const clearSelection = () => {
    setSelectedText("");
    setSelectionRects([]);
    setSelectionEditor(null);
    setSelectionRevision("");
  };
  const sendSelectedRevision = () => {
    const instruction = selectionRevision.trim();
    if (!instruction || !selectedText) return;
    onRevise(`Selected plan text:\n${selectedText}\n\nRequested change:\n${instruction}`);
    clearSelection();
  };
  return (
    <div data-plan-surface={preview ? "preview-plan" : "chat-plan"} className={preview ? "flex size-full flex-col overflow-hidden bg-surface-1" : "mx-3 my-3 overflow-hidden rounded-xl border border-brand/30 bg-surface-2"}>
      <div className="border-b border-line bg-brand/5 px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-fg"><Check className="size-4 text-brand" /> Your plan is ready</div>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">Review it before building. Highlight any part of the plan to request a focused change.</p>
      </div>
      {(planState.generatedAssets?.length || planState.assetBatch) ? (
        <div className="border-b border-line p-3 sm:p-4">
          <GeneratedAssetGallery assets={planState.generatedAssets} batch={planState.assetBatch} variant={preview ? "preview" : "chat"} />
        </div>
      ) : null}
      <div data-plan-content className={preview ? "relative plan-markdown min-h-0 flex-1 overflow-y-auto px-5 py-7 text-sm leading-7 text-fg sm:px-8 lg:px-12" : "relative plan-markdown max-h-[46vh] overflow-y-auto px-4 py-4 text-sm leading-relaxed text-fg"} onMouseUp={captureSelection}>
        {selectionRects.map((rect, index) => <span key={`${rect.top}-${rect.left}-${index}`} aria-hidden className="pointer-events-none absolute z-0 rounded bg-brand/25 ring-1 ring-brand/50" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />)}
        <div className="relative z-10 mx-auto min-w-0 w-full max-w-[70ch]">
          <PlanMarkdown content={planState.plan} />
        </div>
      </div>
      {selectionEditor && selectedText && (
        <div
          className="fixed z-50 flex w-[min(360px,calc(100vw-24px))] items-center gap-1 rounded-full border border-line-strong bg-surface-2 p-1.5 shadow-2xl"
          style={{ left: selectionEditor.left, top: selectionEditor.top, transform: selectionEditor.placement === "above" ? "translateY(-100%)" : undefined }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <input
            ref={revisionInputRef}
            value={selectionRevision}
            onChange={(event) => setSelectionRevision(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                clearSelection();
              } else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                sendSelectedRevision();
              }
            }}
            placeholder="Describe the change…"
            aria-label="Describe a change to the selected plan text"
            className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-fg outline-none placeholder:text-fg-subtle"
          />
          <button type="button" onClick={sendSelectedRevision} disabled={isLoading || !selectionRevision.trim()} aria-label="Save change" className="grid size-8 shrink-0 place-items-center rounded-full bg-fg/60 text-surface-1 transition-colors hover:bg-fg disabled:opacity-40"><ArrowUp className="size-4" /></button>
        </div>
      )}
      {!preview && (
        <div className="flex items-center justify-end gap-2 border-t border-line p-3">
          <button type="button" onClick={onSkip} disabled={isLoading} className="rounded-md px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40">Skip plan</button>
          <button type="button" onClick={onApprove} disabled={isLoading} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-brand-fg disabled:opacity-40">Approve &amp; build</button>
        </div>
      )}
    </div>
  );
}
