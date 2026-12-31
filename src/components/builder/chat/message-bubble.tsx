"use client";

import { projectConnectorNames } from "@/lib/builder/connectors";

import * as React from "react";
import { CheckCircle2, Copy, FileText, Paperclip, Pencil } from "lucide-react";
import type { ChatAttachment, ChatMessage } from "@/types";
import { Markdown } from "@/components/common/markdown";
import { AuthenticatedImage } from "@/components/ui/authenticated-image";
import { cn } from "@/lib/utils";
import {
  attachmentLabel,
  attachmentTextParts,
  isImageAttachment,
  type AttachmentTextPart,
} from "@/lib/builder/attachment-utils";
import { FilePreviewDialog } from "./file-preview-dialog";
import { PreviewContextChips } from "./preview-context-chips";
import { Button } from "@/components/ui/button";
import { readPreviewMessage } from "@/lib/builder/preview-interactions";
import { toast } from "@/lib/toast";

export function MessageBubble({
  message,
  onReference,
  onReplay,
  replayDisabled,
}: {
  message: ChatMessage;
  onReference?: (file: ChatAttachment) => void;
  onReplay?: (text: string) => Promise<void>;
  replayDisabled?: boolean;
}) {
  const [preview, setPreview] = React.useState<ChatAttachment | null>(null);
  const [draft, setDraft] = React.useState<string | null>(null);
  const [replaying, setReplaying] = React.useState(false);
  const [editError, setEditError] = React.useState("");

  if (message.kind === "notice" || message.isNotice) {
    return <p className="cursor-text select-text py-1 text-center text-xs text-fg-subtle">{message.text}</p>;
  }

  const isUser = message.sender === "user";
  const isCompletionSummary = !isUser && (
    message.id.startsWith("plan-summary-") || message.text.includes("## Your site is live")
  );
  if (isCompletionSummary) {
    return <BuildSummaryBubble message={message} />;
  }

  const time = new Date(message.timestamp);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const day = time.toDateString() === today.toDateString() ? "Today" : time.toDateString() === yesterday.toDateString()
    ? "Yesterday" : time.toLocaleDateString([], { month: "short", day: "numeric" });
  const timestamp = `${day} at ${time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const previewMessage = isUser ? readPreviewMessage(message.text) : null;
  const displayText = previewMessage?.text ?? message.text;
  const files = message.files ?? [];
  const images = files.filter(isImageAttachment);
  const documents = files.filter((file) => !isImageAttachment(file));
  const references = images.filter((file) => file.isReference === true);
  const textParts = attachmentTextParts(displayText, files);
  const inlineReferenceIds = new Set(
    textParts.flatMap((part) => (part.type === "reference" ? [part.file.id] : [])),
  );
  const fallbackReferences = references.filter((file) => !inlineReferenceIds.has(file.id) &&
    !previewMessage?.attachmentNames.includes(file.name));
  const hasInlineReferences = inlineReferenceIds.size > 0;
  const hasText = displayText.trim().length > 0 || fallbackReferences.length > 0;
  const submitEdit = async () => {
    const editedText = draft?.trim();
    if (!onReplay || replayDisabled || replaying || !editedText || editedText === displayText.trim()) return;
    setReplaying(true);
    setEditError("");
    try {
      await onReplay(previewMessage ? editedText + "\n\n" + previewMessage.suffix : editedText);
      setDraft(null);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not revert and resend this message.");
    } finally {
      setReplaying(false);
    }
  };

  return (
    <>
      <div className={cn("group/message flex select-text flex-col", isUser ? "w-fit max-w-full self-end items-end" : "w-full items-start")}>

        {images.length > 0 && (
          <ImageGrid
            images={images}
            alignRight={isUser}
            onOpen={setPreview}
            onReference={onReference}
          />
        )}

        {documents.length > 0 && (
          <div className={cn("mb-2 flex max-w-[90%] flex-wrap gap-1.5", isUser ? "justify-end" : "justify-start")}>
            {documents.map((file) => (
              <button
                key={file.id}
                type="button"
                onClick={() => setPreview(file)}
                className="inline-flex max-w-48 items-center gap-2 rounded-lg border border-line bg-surface-1 px-2.5 py-2 text-xs text-fg-muted shadow-card transition hover:border-line-strong hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <FileText className="size-3.5 shrink-0" />
                <span className="truncate">{file.name}</span>
              </button>
            ))}
          </div>
        )}

        {draft !== null && isUser ? (
          <form className="w-[min(24rem,75vw)] max-w-full space-y-2 rounded-xl border border-line bg-surface-1 p-3"
            onSubmit={event => { event.preventDefault(); void submitEdit(); }}>
            <textarea autoFocus aria-label="Edit message" value={draft} onChange={event => setDraft(event.target.value)}
              disabled={replaying} rows={4} className="block w-full resize-y rounded-md border border-line bg-canvas px-2 py-1.5 text-sm text-fg" />
            <p className="text-xs text-fg-muted">Restore the code from before this message and run your edit. Later messages, checkpoints, and database data are kept.</p>
            {editError && <p role="alert" className="text-xs text-danger-text">{editError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={replaying} onClick={() => setDraft(null)}>Cancel</Button>
              <Button type="submit" size="sm" loading={replaying} disabled={replayDisabled || !draft.trim() || draft.trim() === displayText.trim()}>
                {replaying ? "Restoring…" : "Revert and resend"}
              </Button>
            </div>
          </form>
        ) : (hasText || previewMessage) && (
          <div
            className={cn(
              "relative max-w-[90%] cursor-text select-text rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-card md:max-w-[82%]",
              isUser
                ? "rounded-br-sm bg-brand text-brand-fg"
                : message.kind === "error"
                  ? "rounded-bl-sm border border-danger/30 bg-danger-soft text-danger-text"
                  : "rounded-bl-sm border border-line bg-surface-1 text-fg",
            )}
          >
            {isUser && Boolean(message.connectorIds?.length) && <div className="mb-1 flex flex-wrap gap-1">
              {message.connectorIds?.map(id => <span key={id} className="rounded-full border border-current/25 px-2 py-0.5 text-xs leading-tight">{projectConnectorNames[id]}</span>)}
            </div>}
            {previewMessage && <PreviewContextChips context={previewMessage.context} className={hasText ? "mb-2" : undefined} />}
            {hasText && (isUser || hasInlineReferences ? (
              <p
                className={cn(
                  "select-text whitespace-pre-wrap",
                  isUser && "selection:bg-white/35 selection:text-white",
                )}
              >
                <InlineMessageText parts={textParts} isUser={isUser} onOpen={setPreview} />
                {fallbackReferences.map((file) => (
                  <React.Fragment key={`fallback-reference-${file.id}`}>
                    {" "}
                    <InlineReferenceChip
                      file={file}
                      label={attachmentLabel(file, images.findIndex((image) => image.id === file.id))}
                      isUser={isUser}
                      onOpen={setPreview}
                    />
                  </React.Fragment>
                ))}
              </p>
            ) : (
              <Markdown
                content={message.text}
                className={cn(
                  "gap-2 text-sm [&_p]:my-0",
                  message.kind === "error" ? "text-danger-text" : "text-fg-muted",
                )}
              />
            ))}
            {message.isStreaming && (
              <span
                className="ml-1 inline-block h-4 w-0.5 animate-pulse rounded-full bg-current align-middle opacity-50"
                aria-label="Streaming response"
              />
            )}
          </div>
        )}
        {isUser && draft === null && (
          <div className="flex min-h-6 items-center gap-0.5 pr-1 text-xs text-fg-subtle [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100">
            <time dateTime={message.timestamp}>{timestamp}</time>
            {message.replayOfRequestId && <span>· Edited</span>}
            {displayText && <Button variant="ghost" size="icon-sm" className="size-7 [&_svg]:size-3" aria-label="Copy message" title="Copy message"
              onClick={() => void navigator.clipboard.writeText(displayText).then(
                () => toast({ title: "Message copied", variant: "success" }),
                () => toast({ title: "Could not copy message", variant: "destructive" }),
              )}><Copy /></Button>}
            {onReplay && <Button variant="ghost" size="icon-sm" className="size-7" aria-label="Edit message" title="Edit message" disabled={replayDisabled}
              onClick={() => { setEditError(""); setDraft(displayText); }}><Pencil /></Button>}
          </div>
        )}
      </div>

      <FilePreviewDialog file={preview} onClose={() => setPreview(null)} onReference={onReference} />
    </>
  );
}

function BuildSummaryBubble({ message }: { message: ChatMessage }) {
  const body = message.text.replace(/^##\s+Your site is live\s*/i, "").trim();

  return (
    <div className="w-full max-w-[94%] cursor-text select-text overflow-hidden rounded-2xl border border-brand/25 bg-surface-1 shadow-card">
      <div className="flex items-center gap-3 border-b border-line bg-surface-2/70 px-4 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand/15 text-brand-text">
          <CheckCircle2 className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg">Your site is live</p>
          <p className="text-xs text-fg-muted">Ready to review in the preview</p>
        </div>
      </div>
      <div className="px-4 py-4">
        <Markdown
          content={body}
          className="gap-3 text-sm [&_h3]:mt-1 [&_h3]:text-sm [&_h3]:font-semibold [&_li]:text-fg-muted [&_p:last-child]:text-fg-subtle"
        />
      </div>
    </div>
  );
}

function InlineMessageText({
  parts,
  isUser,
  onOpen,
}: {
  parts: AttachmentTextPart[];
  isUser: boolean;
  onOpen: (file: ChatAttachment) => void;
}) {
  return parts.map((part, index) =>
    part.type === "text" ? (
      <React.Fragment key={`text-${index}`}>{part.value}</React.Fragment>
    ) : (
      <InlineReferenceChip
        key={`reference-${part.file.id}-${index}`}
        file={part.file}
        label={part.label}
        isUser={isUser}
        onOpen={onOpen}
      />
    ),
  );
}

function InlineReferenceChip({
  file,
  label,
  isUser,
  onOpen,
}: {
  file: ChatAttachment;
  label: string;
  isUser: boolean;
  onOpen: (file: ChatAttachment) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(file)}
      aria-label={`Preview ${label}`}
      className={cn(
        "mx-0.5 inline-flex h-6 max-w-28 items-center gap-1 rounded-md border px-1.5 align-middle text-[11px] font-semibold shadow-sm transition hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
        isUser
          ? "border-white/25 bg-white/15 text-brand-fg hover:bg-white/25"
          : "border-brand/25 bg-brand/8 text-brand-text hover:border-brand/45 hover:bg-brand/12",
      )}
    >
      {isImageAttachment(file) ? (
        <AuthenticatedImage
          src={file.url}
          alt=""
          className="size-3.5 shrink-0 rounded-[3px] object-cover"
        />
      ) : (
        <FileText className="size-3.5 shrink-0" />
      )}
      <span className="truncate">{label}</span>
    </button>
  );
}

function ImageGrid({
  images,
  alignRight,
  onOpen,
  onReference,
}: {
  images: ChatAttachment[];
  alignRight: boolean;
  onOpen: (file: ChatAttachment) => void;
  onReference?: (file: ChatAttachment) => void;
}) {
  return (
    <div
      className={cn(
        "mb-2 flex max-w-[90%] flex-wrap gap-1.5",
        alignRight ? "self-end" : "self-start",
      )}
    >
      {images.map((file, index) => {
        const label = attachmentLabel(file, index);
        return (
          <div key={file.id} className="group relative size-[60px] shrink-0">
            <button
              type="button"
              onClick={() => onOpen(file)}
              aria-label={`Preview ${label}`}
              className="block size-full overflow-hidden rounded-xl border border-line bg-surface-2 shadow-card transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <AuthenticatedImage
                src={file.url}
                alt={label}
                className="size-full object-cover transition-transform duration-200 group-hover:scale-105"
              />
            </button>
            {onReference && (
              <button
                type="button"
                aria-label={`Use ${label} as a reference`}
                title="Reference"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onReference(file);
                }}
                className="absolute right-1 top-1 grid size-6 place-items-center rounded-md bg-black/60 text-white opacity-0 shadow-sm transition-[background-color,opacity] hover:bg-black/80 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <Paperclip className="size-3" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
