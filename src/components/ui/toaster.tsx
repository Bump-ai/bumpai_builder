"use client";

import { CheckCircle2, AlertCircle, Info, TriangleAlert, X } from "lucide-react";
import { useToasts, dismissToast, type ToastVariant } from "@/lib/toast";
import { cn } from "@/lib/utils";

const iconFor: Record<ToastVariant, React.ReactNode> = {
  default: <Info className="size-4 text-brand-text" />,
  success: <CheckCircle2 className="size-4 text-success" />,
  destructive: <AlertCircle className="size-4 text-danger-text" />,
  warning: <TriangleAlert className="size-4 text-fg-muted" />,
  info: <Info className="size-4 text-brand-text" />,
};

export function Toaster() {
  const toasts = useToasts();

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 p-4 sm:inset-x-auto sm:right-0 sm:items-end">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.variant === "destructive" ? "alert" : "status"}
          className={cn(
            "pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border bg-surface-2 p-3.5 shadow-overlay animate-slide-up-fade",
            t.variant === "destructive" ? "border-danger/40" : "border-line",
          )}
        >
          <span className="mt-0.5 shrink-0">{iconFor[t.variant]}</span>
          <div className="flex-1 pt-px">
            <p className="text-sm font-medium text-fg">{t.title}</p>
            {t.description && <p className="mt-0.5 text-xs leading-relaxed text-fg-subtle">{t.description}</p>}
          </div>
          <button
            aria-label="Dismiss"
            onClick={() => dismissToast(t.id)}
            className="grid size-6 shrink-0 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
