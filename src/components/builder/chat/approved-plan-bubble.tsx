"use client";

import { ChevronRight, FileText } from "lucide-react";
import type { BuilderPlanState } from "@/types";
import { GeneratedAssetGallery } from "./generated-asset-gallery";

export function ApprovedPlanBubble({ planState, isBuilding, onOpenDetails }: { planState: BuilderPlanState; isBuilding: boolean; onOpenDetails: () => void }) {
  const answers = planState.questions
    .map((question) => ({ question: question.question, answer: planState.answers[question.id] }))
    .filter((entry) => Boolean(entry.answer));

  return (
    <div className="w-full overflow-hidden rounded-xl border border-line bg-surface-1 shadow-card">
      <button
        type="button"
        onClick={onOpenDetails}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-surface-2"
      >
        <span className="text-xs font-semibold text-fg">{isBuilding ? "Reading approved plan" : "Built your site"}</span>
        <ChevronRight className="size-4 text-fg-subtle" />
      </button>
      <button
        type="button"
        onClick={onOpenDetails}
        className="mx-3 mb-3 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-left text-sm font-medium text-fg"
      >
        <FileText className="size-4 text-fg-subtle" />
        <span className="flex-1">Plan</span>
        <span className="text-xs font-normal text-fg-subtle">{answers.length} answers</span>
      </button>
      {answers.length > 0 && <details className="mx-3 mb-3 rounded-lg border border-line px-3 py-2 text-xs">
        <summary className="cursor-pointer font-medium text-fg">Questions and answers</summary>
        <dl className="mt-2 space-y-2">
          {answers.map(({ question, answer }) => <div key={question}>
            <dt className="font-medium text-fg">{question}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-fg-muted">{answer}</dd>
          </div>)}
        </dl>
      </details>}
      {(planState.generatedAssets?.length || planState.assetBatch) ? (
        <div className="border-t border-line p-2">
          <GeneratedAssetGallery assets={planState.generatedAssets} batch={planState.assetBatch} onOpenDetails={onOpenDetails} />
        </div>
      ) : null}
    </div>
  );
}
