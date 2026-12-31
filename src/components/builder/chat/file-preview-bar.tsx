"use client";

import { FileText, Plus, X } from "lucide-react";
import type { ChatAttachment } from "@/types";
import { AuthenticatedImage } from "@/components/ui/authenticated-image";
import { attachmentLabel, isImageAttachment } from "@/lib/builder/attachment-utils";
import { cn } from "@/lib/utils";

/** bump_ai-style image-only thumbnails with compact hover controls. */
export function FilePreviewBar({
  files,
  onRemove,
  onInsert,
}: {
  files: ChatAttachment[];
  onRemove: (id: string) => void;
  onInsert: (file: ChatAttachment) => void;
}) {
  if (files.length === 0) return null;

  return (
    <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto border-b border-line px-3 py-2.5">
      {files.map((file, index) => {
        const label = attachmentLabel(file, index);
        const isImage = isImageAttachment(file);

        return (
          <div
            key={file.id}
            className={cn(
              "group relative size-16 shrink-0 overflow-hidden rounded-lg border bg-surface-2 shadow-card transition duration-150 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-md",
              file.isReference ? "border-brand/50 ring-1 ring-brand/15" : "border-line",
            )}
          >
            {isImage ? (
              <AuthenticatedImage
                src={file.url}
                alt="Attached image preview"
                className="size-full object-cover"
              />
            ) : (
              <div className="grid size-full place-items-center text-fg-subtle">
                <FileText className="size-5" />
              </div>
            )}

            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onInsert(file)}
              aria-label={`Insert ${label} as a reference`}
              title="Insert reference in text"
              className="absolute inset-0 grid place-items-center bg-black/35 text-white opacity-0 transition duration-150 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
            >
              <Plus className="size-5 drop-shadow-sm" />
            </button>

            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onRemove(file.id)}
              aria-label={`Remove ${label}`}
              title="Remove image"
              className="absolute right-0.5 top-0.5 z-10 grid size-4 place-items-center rounded-full bg-black/70 text-white opacity-0 transition hover:bg-danger group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <X className="size-2.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
