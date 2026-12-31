"use client";

import * as React from "react";
import { Check, Copy, Download, FileText, MessageSquarePlus, X } from "lucide-react";
import type { ChatAttachment } from "@/types";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { AuthenticatedImage } from "@/components/ui/authenticated-image";
import { fetchBuilderResource } from "@/lib/api/authenticated-resource";
import { toast } from "@/lib/toast";
import { attachmentLabel, isImageAttachment } from "@/lib/builder/attachment-utils";

export function FilePreviewDialog({
  file,
  onClose,
  onReference,
}: {
  file: ChatAttachment | null;
  onClose: () => void;
  onReference?: (file: ChatAttachment) => void;
}) {
  const label = file ? attachmentLabel(file) : "File preview";

  const download = async () => {
    if (!file) return;
    let objectUrl: string | null = null;
    let href = file.url;
    try {
      const response = await fetchBuilderResource(file.url, {
        headers: { Accept: "*/*" },
      });
      if (!response.ok) throw new Error(`Download failed (${response.status}).`);
      const blob = await response.blob();
      objectUrl = URL.createObjectURL(blob);
      href = objectUrl;
    } catch {
      // Remote attachments can reject a browser-side fetch. The original URL
      // remains a valid fallback for the download anchor.
    }
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = file.name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  };

  const copy = async () => {
    if (!file) return;
    try {
      if (isImageAttachment(file) && "ClipboardItem" in window && navigator.clipboard?.write) {
        const response = await fetchBuilderResource(file.url, {
          headers: { Accept: "image/*" },
        });
        if (!response.ok) throw new Error(`Copy failed (${response.status}).`);
        const blob = await response.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
      } else {
        await navigator.clipboard.writeText(file.url);
      }
      toast({ title: "Copied", description: "The file was copied to your clipboard.", variant: "success" });
    } catch {
      try {
        await navigator.clipboard.writeText(file.url);
        toast({ title: "Copied", description: "The file reference was copied.", variant: "success" });
      } catch {
        toast({ title: "Copy failed", description: "Your browser did not allow clipboard access.", variant: "destructive" });
      }
    }
  };

  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        hideClose
        className="flex h-[min(90vh,850px)] max-w-5xl grid-rows-none flex-col gap-0 overflow-hidden p-0"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface-1 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="size-4 shrink-0 text-fg-subtle" />
            <span className="max-w-[45vw] truncate text-sm font-medium text-fg" title={file?.name}>
              {label}
            </span>
            {file?.isReference && (
              <span
                className="grid size-5 place-items-center rounded-full bg-brand/10 text-brand-text"
                aria-label="Selected as a reference"
                title="Selected as a reference"
              >
                <Check className="size-3" />
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {file && onReference && (
              <button
                type="button"
                onClick={() => {
                  onReference(file);
                  onClose();
                }}
                className="inline-flex h-9 items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-3"
              >
                <MessageSquarePlus className="size-3.5" />
                Use as Reference
              </button>
            )}
            <button type="button" onClick={download} className="inline-flex h-9 items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-3">
              <Download className="size-3.5" />
              Download
            </button>
            <button type="button" onClick={copy} className="inline-flex h-9 items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-3">
              <Copy className="size-3.5" />
              Copy
            </button>
            <button type="button" onClick={onClose} className="inline-flex h-9 items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-3">
              <X className="size-3.5" />
              Close
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-surface-2/60 p-4 sm:p-6">
          {file && isImageAttachment(file) ? (
            <AuthenticatedImage
              src={file.url}
              alt={label}
              className="max-h-full max-w-full rounded-xl border border-line bg-surface-1 object-contain shadow-card"
            />
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <span className="grid size-16 place-items-center rounded-xl border border-line bg-surface-1 text-fg-subtle">
                <FileText className="size-7" />
              </span>
              <p className="text-sm font-medium text-fg">{file?.name}</p>
              <p className="text-xs text-fg-muted">Download this file to inspect its contents.</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
