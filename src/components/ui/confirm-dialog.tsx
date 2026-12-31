"use client";

import * as React from "react";
import { AlertTriangle, Trash2, FolderInput } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./dialog";
import { Button } from "./button";
import { cn } from "@/lib/utils";

const icons = {
  alert: AlertTriangle,
  trash: Trash2,
  folder: FolderInput,
};

export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  title,
  description,
  confirmText = "Confirm",
  cancelText = "Cancel",
  variant = "danger",
  icon = "alert",
  loading = false,
  onCloseAutoFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "default";
  icon?: keyof typeof icons;
  loading?: boolean;
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
  children?: React.ReactNode;
}) {
  const Icon = icons[icon];
  const [pending, setPending] = React.useState(false);
  const confirm = async () => {
    if (pending || loading) return;
    setPending(true);
    try {
      await onConfirm();
    } catch {
      // Callers own their domain-specific error message.
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The description is optional, so when it is omitted there is no element for
          Radix to point aria-describedby at. Opt out ONLY in that case — the key
          must be spread conditionally, because `aria-describedby={undefined}` is a
          present key and would override (and break) the association when a
          description IS supplied. This primitive is used app-wide, so the dangling
          reference would otherwise surface on every description-less confirm. */}
      <DialogContent className="max-w-md" onCloseAutoFocus={onCloseAutoFocus} {...(description ? {} : { "aria-describedby": undefined })}>
        <DialogHeader>
          <div className="flex items-start gap-3">
            <div
              className={cn(
                "grid size-9 shrink-0 place-items-center rounded-md",
                variant === "danger" ? "bg-surface-3 text-danger-text" : "bg-surface-3 text-fg-muted",
              )}
            >
              <Icon className="size-[18px]" />
            </div>
            <div className="flex flex-col gap-1.5 pt-0.5">
              <DialogTitle className="text-base">{title}</DialogTitle>
              {description && <DialogDescription>{description}</DialogDescription>}
            </div>
          </div>
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {cancelText}
          </Button>
          <Button
            variant={variant === "danger" ? "destructive" : "primary"}
            onClick={() => void confirm()}
            loading={loading || pending}
            disabled={loading || pending}
          >
            {confirmText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
