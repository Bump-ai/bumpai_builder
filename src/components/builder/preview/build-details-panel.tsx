"use client";

import { ArrowLeft, Check, FilePenLine, FilePlus2, Hammer, Loader2, Trash2 } from "lucide-react";
import { PlanMarkdown } from "@/components/builder/plan-markdown";
import { GeneratedAssetGallery } from "@/components/builder/chat/generated-asset-gallery";
import type { BuilderPlanState, ChatMessage } from "@/types";

export function BuildDetailsPanel({ planState, messages, isBuilding, onBack }: {
  planState: BuilderPlanState;
  messages: ChatMessage[];
  isBuilding: boolean;
  onBack: () => void;
}) {
  const answers = planState.questions
    .map((question) => ({ question: question.question, answer: planState.answers[question.id] }))
    .filter((entry) => Boolean(entry.answer));
  const execution = messages.filter((message) => message.kind === "activity" || message.kind === "edits");

  return (
    <div className="flex size-full flex-col overflow-hidden bg-surface-1">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-2 rounded-md border border-line px-3 py-1.5 text-sm font-medium text-fg hover:bg-surface-2">
          <ArrowLeft className="size-4" /> Back to latest
        </button>
        <span className="text-sm font-semibold text-fg">Details</span>
        <span className="w-24" aria-hidden />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8">
        <div className="mx-auto w-full max-w-4xl space-y-6">
          <TimelineRow icon={<Check className="size-4 text-success" />} title="Questions answered">
            <div className="rounded-xl border border-line bg-surface-2 p-4">
              {answers.map((entry) => <div key={entry.question} className="mb-3 last:mb-0"><p className="text-xs text-fg-muted">{entry.question}</p><p className="mt-1 text-sm font-semibold text-fg">{entry.answer}</p></div>)}
            </div>
          </TimelineRow>
          <TimelineRow icon={<Check className="size-4 text-success" />} title="Wrote plan" />
          <TimelineRow icon={<Check className="size-4 text-success" />} title="Read approved plan">
            <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-line bg-surface-2 p-5"><PlanMarkdown content={planState.plan || "The approved plan is ready."} /></div>
          </TimelineRow>
          {(planState.generatedAssets?.length || planState.assetBatch) ? (
            <TimelineRow icon={planState.assetBatch?.status === "generating" ? <Loader2 className="size-4 animate-spin text-brand" /> : <Check className="size-4 text-success" />} title="Generated approved images">
              <GeneratedAssetGallery assets={planState.generatedAssets} batch={planState.assetBatch} variant="preview" />
            </TimelineRow>
          ) : null}
          {execution.map((message) => {
            if (message.kind === "activity" && message.activity) {
              const activity = message.activity;
              return <TimelineRow key={message.id} icon={activity.status === "running" || activity.status === "pending" ? <Loader2 className="size-4 animate-spin text-brand" /> : <Hammer className="size-4 text-fg-subtle" />} title={activity.label}>{activity.detail && <p className="rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm text-fg-muted">{activity.detail}</p>}</TimelineRow>;
            }
            return <TimelineRow key={message.id} icon={<FilePenLine className="size-4 text-fg-subtle" />} title="Edited files"><div className="rounded-xl border border-line bg-surface-2 p-2">{(message.edits || []).map((edit) => { const Icon = edit.action === "create" ? FilePlus2 : edit.action === "delete" ? Trash2 : FilePenLine; return <div key={`${message.id}-${edit.path}`} className="flex items-center gap-2 px-2 py-2 text-sm text-fg"><Icon className="size-4 text-fg-subtle" /><code className="break-all text-xs">{edit.path}</code></div>; })}</div></TimelineRow>;
          })}
          <TimelineRow icon={isBuilding ? <Loader2 className="size-4 animate-spin text-brand" /> : <Check className="size-4 text-success" />} title={isBuilding ? "Building your web app" : "Your web app is ready"} />
        </div>
      </div>
    </div>
  );
}

function TimelineRow({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return <section className="relative pl-10 before:absolute before:bottom-[-1.5rem] before:left-[15px] before:top-7 before:w-px before:bg-line last:before:hidden"><span className="absolute left-2 top-0 grid size-4 place-items-center">{icon}</span><h3 className="mb-3 text-sm font-semibold text-fg">{title}</h3>{children}</section>;
}
