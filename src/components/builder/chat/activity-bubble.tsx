"use client";

import { Check, CircleAlert, CircleHelp, Loader2, Square } from "lucide-react";
import type { BuilderActivity } from "@/types";
import { cn } from "@/lib/utils";

export function ActivityBubble({ activity }: { activity: BuilderActivity }) {
  const icon =
    activity.status === "running" || activity.status === "pending" ? (
      <Loader2 className="size-3.5 animate-spin text-brand-text" />
    ) : activity.status === "completed" ? (
      <Check className="size-3.5 text-success" />
    ) : activity.status === "unknown" ? (
      <CircleHelp className="size-3.5 text-fg-subtle" />
    ) : activity.status === "cancelled" ? (
      <Square className="size-3 text-fg-subtle" />
    ) : (
      <CircleAlert className="size-3.5 text-danger-text" />
    );

  return (
    <div className="flex w-full justify-start">
      <div
        className={cn(
          "w-full max-w-[92%] rounded-xl border bg-surface-1 px-3.5 py-3 shadow-card",
          activity.status === "failed" ? "border-danger/30" : "border-line",
        )}
      >
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center">{icon}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-3">
              <p className="truncate text-xs font-semibold text-fg">{activity.label}</p>
              {activity.progress != null && (
                <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">{activity.progress}%</span>
              )}
            </div>
            {activity.detail && (activity.repairing ? (
              <details className="mt-1 text-xs text-fg-muted">
                <summary className="cursor-pointer">View build details</summary>
                <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{activity.detail}</p>
              </details>
            ) : (
              <p className={cn(
                "mt-0.5 text-xs text-fg-muted",
                activity.status === "failed" ? "whitespace-pre-wrap break-words leading-relaxed" : "truncate",
              )}>
                {activity.detail}
              </p>
            ))}
            {activity.progress != null && (
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-3">
                <div
                  className={cn(
                    "h-full rounded-full transition-[width,background-color] duration-300",
                    activity.status === "failed" ? "bg-danger" : "bg-brand",
                  )}
                  style={{ width: `${Math.max(0, Math.min(100, activity.progress))}%` }}
                />
              </div>
            )}
            {activity.tool && activity.tool !== "build_project" && activity.tool !== "publish_internal" && activity.tool !== "security_review" && (
              <code className="mt-2 inline-flex rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-fg-subtle">
                {activity.tool}
              </code>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
