"use client";

import * as React from "react";
import { ArrowRight, ArrowUp, Paperclip, Square } from "lucide-react";
import type { ApiKey, ApiKeyInput, BuilderMode, ChatAttachment, Folder, SendBuilderMessageInput } from "@/types";
import { addApiKey, listApiKeys, removeApiKey, setDefaultApiKey } from "@/lib/api/api-keys";
import { Tooltip } from "@/components/ui/tooltip";
import { FilePreviewBar } from "./file-preview-bar";
import { ModelSelector } from "./model-selector";
import { UnifiedKeySelector } from "./unified-key-selector";
import { ApiKeySettings } from "./api-key-settings";
import { ReasoningSelector } from "./reasoning-selector";
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from "@/lib/builder/reasoning-effort";
import { readReasoningPreference, saveReasoningPreference } from "@/lib/builder/reasoning-preference";
import { cn } from "@/lib/utils";
import { isImageAttachment } from "@/lib/builder/attachment-utils";
import { providerForModelId, resolveModelApiKeyId } from "@/lib/builder/model-access";
import { DEFAULT_MODEL_ID } from "@/lib/builder/platform-models";
import { readBuilderModelPreference, saveBuilderModelPreference } from "@/lib/builder/model-preference";
import { resolveAuthenticatedImageUrl } from "@/lib/api/authenticated-resource";
import { ModeSelector } from "./mode-selector";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DashboardPromptTools } from "./dashboard-prompt-tools";
import { DashboardAddMenu, type DashboardAddOptions } from "./dashboard-add-menu";

const PLACEHOLDER = "How can I help you build today?";

interface PromptInputProps {
  onSend: (
    input: SendBuilderMessageInput,
  ) => void | boolean | Promise<void | boolean>;
  isLoading?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  variant?: "builder" | "dashboard";
  placeholder?: string;
  initialPrompt?: string;
  submitLabel?: string;
  loadingLabel?: string;
  folders?: Folder[];
  selectedFolderId?: string | null;
  onFolderSelect?: (folderId: string | null) => void;
  onCreateFolder?: (
    name: string,
    visibility: "workspace" | "personal",
  ) => Promise<Folder | null>;
  dashboardAddOptions?: DashboardAddOptions;
  /** Keeps the composer aligned when approving or skipping a persisted plan changes the Builder mode. */
  syncedMode?: BuilderMode;
  hasActivePlan?: boolean;
  hasReadyPlan?: boolean;
  onApprovePlan?: () => void;
  onSkipPlan?: () => void;
  contextChips?: React.ReactNode;
  canSendWithoutPrompt?: boolean;
  contextPending?: boolean;
  queueWhileBusy?: boolean;
}

export interface PromptInputHandle {
  referenceFile: (file: ChatAttachment) => void;
  setPrompt: (value: string) => void;
  focus: () => void;
}

const extensionFor = (file: File) => {
  const dot = file.name.lastIndexOf(".");
  if (dot > 0) return file.name.slice(dot + 1).toLowerCase();
  const subtype = file.type.split("/")[1] ?? "png";
  return subtype.split("+")[0].toLowerCase();
};

function readAsAttachment(file: File, name: string, label?: string): Promise<ChatAttachment> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `f-${Date.now()}-${name}`,
        name,
        label,
        url: String(reader.result),
        type: file.type,
        isReference: file.type.startsWith("image/"),
      });
    reader.readAsDataURL(file);
  });
}

function insertPlainText(
  editor: HTMLDivElement,
  value: string,
  storedRange?: Range | null,
): Range | null {
  const text = value.replace(/\r\n?/g, "\n");
  if (!text) return null;

  const selection = window.getSelection();
  const selectedRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const activeRange = selectedRange && editor.contains(selectedRange.commonAncestorContainer)
    ? selectedRange.cloneRange()
    : null;
  const rememberedRange = storedRange && editor.contains(storedRange.commonAncestorContainer)
    ? storedRange.cloneRange()
    : null;
  const range = activeRange ?? rememberedRange ?? document.createRange();
  if (!activeRange && !rememberedRange) {
    range.selectNodeContents(editor);
    range.collapse(false);
  }

  range.deleteContents();
  const fragment = document.createDocumentFragment();
  let finalNode: Node | null = null;
  text.split("\n").forEach((line, index) => {
    if (index > 0) {
      finalNode = document.createElement("br");
      fragment.appendChild(finalNode);
    }
    if (line) {
      finalNode = document.createTextNode(line);
      fragment.appendChild(finalNode);
    }
  });
  if (!finalNode) return null;

  range.insertNode(fragment);
  const nextRange = document.createRange();
  nextRange.setStartAfter(finalNode);
  nextRange.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(nextRange);
  editor.focus({ preventScroll: true });
  return nextRange;
}

/**
 * Prompt composer with bump_ai-style inline file pills. Attaching or pasting an
 * image inserts its short reference name, and the thumbnail + can insert it again.
 */
export const PromptInput = React.forwardRef<
  PromptInputHandle,
  PromptInputProps
>(function PromptInput(
  {
    onSend,
    isLoading = false,
    onStop,
    disabled = false,
    variant = "builder",
    placeholder = PLACEHOLDER,
    initialPrompt = "",
    submitLabel,
    loadingLabel,
    folders = [],
    selectedFolderId = null,
    onFolderSelect,
    onCreateFolder,
    dashboardAddOptions,
    syncedMode,
    hasActivePlan = false,
    hasReadyPlan = false,
    onApprovePlan,
    onSkipPlan,
    contextChips,
    canSendWithoutPrompt = false,
    contextPending = false,
    queueWhileBusy = false,
  },
  ref,
) {
  const editorRef = React.useRef<HTMLDivElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [contextRequest, setContextRequest] = React.useState(0);
  const caretRangeRef = React.useRef<Range | null>(null);
  const [files, setFiles] = React.useState<ChatAttachment[]>([]);
  const [isEmpty, setIsEmpty] = React.useState(true);
  const [model, setModel] = React.useState<string>(DEFAULT_MODEL_ID);
  const [reasoningEffort, setReasoningEffort] = React.useState<ReasoningEffort>(DEFAULT_REASONING_EFFORT);
  const [mode, setMode] = React.useState<BuilderMode>("build");
  const [planDecisionOpen, setPlanDecisionOpen] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);

  const nextImageNumberRef = React.useRef(1);
  const labelsByIdRef = React.useRef(new Map<string, string>());

  // BYOK keys (docs: UnifiedKeySelector / ApiKeySettings). Backend-owned; empty
  // locally, leaving "Platform Key" (selectedKeyId null) as the default.
  const [keys, setKeys] = React.useState<ApiKey[]>([]);
  const [selectedKeyId, setSelectedKeyId] = React.useState<string | null>(null);
  const [keySettingsOpen, setKeySettingsOpen] = React.useState(false);
  const [keySettingsView, setKeySettingsView] = React.useState<"list" | "add">("list");
  function openKeySettings(view: "list" | "add") {
    setKeySettingsView(view);
    setKeySettingsOpen(true);
  }
  const [keysLoading, setKeysLoading] = React.useState(true);
  const [keySaving, setKeySaving] = React.useState(false);

  const loadKeys = React.useCallback(
    () =>
      listApiKeys()
        .then((k) => {
          setKeys(k);
          // Validate any persisted selection against available keys.
          setSelectedKeyId((prev) => (prev && k.some((x) => x.id === prev) ? prev : null));
        })
        .catch(() => {})
        .finally(() => setKeysLoading(false)),
    [],
  );

  React.useEffect(() => {
    const preferredModel = readBuilderModelPreference();
    setModel(preferredModel);
    setReasoningEffort(readReasoningPreference(preferredModel));
    const persistedMode = window.localStorage.getItem("bumpai_mode");
    setMode(persistedMode === "plan" ? "plan" : "build");
    setSelectedKeyId(window.localStorage.getItem("bumpai_key") || null);
    void loadKeys();
  }, [loadKeys]);

  React.useEffect(() => {
    if (!syncedMode) return;
    setMode(syncedMode);
    window.localStorage.setItem("bumpai_mode", syncedMode);
  }, [syncedMode]);

  React.useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !initialPrompt || editor.textContent) return;
    editor.textContent = initialPrompt;
    setIsEmpty(false);
  }, [initialPrompt]);

  React.useEffect(() => {
    window.localStorage.setItem("bumpai_key", selectedKeyId ?? "");
  }, [selectedKeyId]);

  React.useEffect(() => {
    if (keysLoading) return;
    setSelectedKeyId((currentKeyId) =>
      resolveModelApiKeyId(keys, model, currentKeyId),
    );
  }, [keys, keysLoading, model]);

  const hasGeminiKey = keys.some((key) => key.provider === "gemini");
  const hasOpenAIKey = keys.some((key) => key.provider === "openai");
  const hasOpenCodeKey = keys.some((k) => k.provider === "opencode");
  const hasOllamaKey = keys.some((k) => k.provider === "ollama");
  const hasDeepSeekKey = keys.some((k) => k.provider === "deepseek");

  const changeModel = (m: string) => {
    setModel(m);
    setReasoningEffort(readReasoningPreference(m));
    saveBuilderModelPreference(m);
    // Platform models use the platform key. BYOK models use a matching provider key.
    setSelectedKeyId((currentKeyId) =>
      resolveModelApiKeyId(keys, m, currentKeyId),
    );
  };

  const changeReasoningEffort = (effort: ReasoningEffort) => {
    setReasoningEffort(effort);
    saveReasoningPreference(model, effort);
  };

  const changeMode = (next: BuilderMode) => {
    if (next === "build" && mode === "plan" && hasActivePlan && onSkipPlan) {
      setPlanDecisionOpen(true);
      return;
    }
    setMode(next);
    window.localStorage.setItem("bumpai_mode", next);
  };

  const resolveReadyPlan = (action: "approve" | "skip") => {
    if (action === "approve") onApprovePlan?.();
    else onSkipPlan?.();
    const nextMode: BuilderMode = action === "approve" ? "build" : "plan";
    setMode(nextMode);
    window.localStorage.setItem("bumpai_mode", nextMode);
    setPlanDecisionOpen(false);
  };

  const syncEditor = React.useCallback(() => {
    const editor = editorRef.current;
    setIsEmpty((editor?.textContent ?? "").trim().length === 0);
    const referencedIds = new Set(
      editor
        ? Array.from(editor.querySelectorAll<HTMLElement>("[data-file-id]")).map(
            (element) => element.dataset.fileId ?? "",
          )
        : [],
    );
    setFiles((prev) =>
      prev.map((file) => ({
        ...file,
        isReference: referencedIds.has(file.id),
      })),
    );
  }, []);

  const rememberCaret = React.useCallback(() => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) caretRangeRef.current = range.cloneRange();
  }, []);

  const insertReference = React.useCallback(
    (file: ChatAttachment) => {
      const editor = editorRef.current;
      if (!editor) return;

      const label = file.label || labelsByIdRef.current.get(file.id) || file.name;
      const selection = window.getSelection();
      const activeRange =
        selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.getRangeAt(0).cloneRange()
          : null;
      const storedRange =
        caretRangeRef.current && editor.contains(caretRangeRef.current.commonAncestorContainer)
          ? caretRangeRef.current.cloneRange()
          : null;
      const range = activeRange ?? storedRange ?? document.createRange();
      if (!activeRange && !storedRange) {
        range.selectNodeContents(editor);
        range.collapse(false);
      }

      const pill = document.createElement("span");
      pill.contentEditable = "false";
      pill.dataset.fileId = file.id;
      pill.dataset.attachmentLabel = label;
      pill.className =
        "mx-0.5 inline-flex items-center gap-1 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 align-middle text-[11px] font-medium text-fg-muted transition-colors hover:bg-surface-3";

      if (isImageAttachment(file)) {
        const image = document.createElement("img");
        image.alt = "";
        image.className = "size-3 rounded-[2px] object-cover";
        void resolveAuthenticatedImageUrl(file.url)
          .then((source) => {
            if (image.isConnected) image.src = source;
          })
          .catch(() => {
            image.remove();
          });
        pill.appendChild(image);
      }

      const text = document.createElement("span");
      text.className = "max-w-20 truncate";
      text.title = label;
      text.textContent = label;
      pill.appendChild(text);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.pillRemove = "true";
      remove.setAttribute("aria-label", `Remove ${label} reference`);
      remove.className =
        "ml-0.5 grid size-3.5 place-items-center rounded-sm text-fg-subtle transition-colors hover:bg-danger-soft hover:text-danger-text";
      remove.innerHTML =
        '<svg viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
      pill.appendChild(remove);

      const trailingSpace = document.createTextNode("\u00a0");
      range.deleteContents();
      range.insertNode(trailingSpace);
      range.insertNode(pill);

      const nextRange = document.createRange();
      nextRange.setStartAfter(trailingSpace);
      nextRange.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(nextRange);
      caretRangeRef.current = nextRange.cloneRange();
      editor.focus({ preventScroll: true });
      setFiles((prev) =>
        prev.map((candidate) =>
          candidate.id === file.id ? { ...candidate, isReference: true } : candidate,
        ),
      );
      syncEditor();
    },
    [syncEditor],
  );

  /** Stage attachments with compact, conversation-local image labels. */
  const stage = React.useCallback(
    async (list: FileList | File[]) => {
      const incoming = Array.from(list);
      if (incoming.length === 0) return;

      const named = incoming.map((file) => {
        const isImage = file.type.startsWith("image/");
        const imageNumber = isImage ? nextImageNumberRef.current++ : undefined;
        const label = imageNumber ? `Image ${imageNumber}` : undefined;
        const originalName = file.name || `${label ?? "Attachment"}.${extensionFor(file)}`;
        const name = /^(?:image)\.(?:png|jpe?g)$/i.test(originalName)
          ? `pasted-image.${extensionFor(file)}`
          : originalName;
        return { file, name, label };
      });

      const added = await Promise.all(named.map(({ file, name, label }) => readAsAttachment(file, name, label)));
      added.forEach((file) => {
        if (file.label) labelsByIdRef.current.set(file.id, file.label);
      });
      setFiles((prev) => [...prev, ...added]);
      added.forEach(insertReference);
    },
    [insertReference],
  );

  // Sent-message references use the same pill insertion path as staged files.
  React.useImperativeHandle(ref, () => ({
    setPrompt: (value) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.textContent = value;
      syncEditor();
    },
    focus: () => editorRef.current?.focus(),
    referenceFile: (file) => {
      const knownLabel = file.label || labelsByIdRef.current.get(file.id);
      const label =
        knownLabel ??
        (isImageAttachment(file) ? `Image ${nextImageNumberRef.current++}` : file.name);
      labelsByIdRef.current.set(file.id, label);
      const referencedFile = { ...file, label, isReference: true };
      setFiles((prev) => {
        const existing = prev.find((candidate) => candidate.id === file.id);
        if (existing) {
          return prev.map((candidate) =>
            candidate.id === file.id ? { ...candidate, label, isReference: true } : candidate,
          );
        }
        return [...prev, referencedFile];
      });
      insertReference(referencedFile);
    },
  }), [insertReference, syncEditor]);

  const removeFile = (id: string) => {
    editorRef.current
      ?.querySelectorAll(`[data-file-id="${CSS.escape(id)}"]`)
      .forEach((element) => element.remove());
    labelsByIdRef.current.delete(id);
    setFiles((prev) => {
      const remaining = prev.filter((f) => f.id !== id);
      if (remaining.length === 0) {
        nextImageNumberRef.current = 1;
        labelsByIdRef.current.clear();
      }
      return remaining;
    });
    syncEditor();
  };

  const parsedPrompt = () => {
    const editor = editorRef.current;
    if (!editor) return "";
    let text = "";

    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        text += (node.nodeValue ?? "").replace(/\u00a0/g, " ");
        return;
      }
      if (!(node instanceof HTMLElement)) return;
      if (node.dataset.fileId) {
        text += ` @${node.dataset.attachmentLabel || "Image"} `;
        return;
      }
      if (node.tagName === "BR") {
        text += "\n";
        return;
      }
      const isBlock = node.tagName === "DIV" || node.tagName === "P";
      if (isBlock && text && !text.endsWith("\n")) text += "\n";
      node.childNodes.forEach(visit);
    };

    editor.childNodes.forEach(visit);
    return text.replace(/[ \t]{2,}/g, " ").replace(/ *\n */g, "\n").trim();
  };

  const submit = async () => {
    if (disabled || (isLoading && !queueWhileBusy)) return;
    const text = parsedPrompt();
    if (contextPending || (!text && files.length === 0 && !canSendWithoutPrompt)) return;
    const referencedIds = new Set(
      Array.from(editorRef.current?.querySelectorAll<HTMLElement>("[data-file-id]") ?? []).map(
        (element) => element.dataset.fileId ?? "",
      ),
    );
    const submittedFiles = files.map((file) => ({
      ...file,
      isReference: referencedIds.has(file.id),
    }));
    const selectedKeyProvider = selectedKeyId
      ? keys.find((key) => key.id === selectedKeyId)?.provider ?? null
      : null;
    const accepted = await onSend({
      prompt: text,
      files: submittedFiles,
      model,
      reasoningEffort,
      selectedKeyId,
      selectedKeyProvider,
      mode,
    });
    if (accepted === false) return;
    if (editorRef.current) editorRef.current.innerHTML = "";
    setFiles([]);
    nextImageNumberRef.current = 1;
    labelsByIdRef.current.clear();
    caretRangeRef.current = null;
    setIsEmpty(true);
  };

  return (
    <div className={variant === "dashboard" ? "p-0" : "p-3"}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled && (!isLoading || queueWhileBusy)) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled && (!isLoading || queueWhileBusy) && e.dataTransfer.files.length) void stage(e.dataTransfer.files);
        }}
        className={cn(
          "flex flex-col rounded-xl border bg-field transition-[border-color,box-shadow] duration-150 ease-out",
          dragging ? "border-brand ring-2 ring-brand/25" : "border-line-strong",
          variant === "dashboard" &&
            "shadow-overlay transition-[border-color,box-shadow] duration-200 focus-within:border-brand/60 focus-within:ring-4 focus-within:ring-brand/10",
        )}
      >
        <FilePreviewBar files={files} onRemove={removeFile} onInsert={insertReference} />
        {contextChips}

        <div className="relative">
          <div
            ref={editorRef}
            role="textbox"
            aria-label="Message"
            aria-multiline="true"
            contentEditable={!disabled}
            suppressContentEditableWarning
            onInput={() => {
              syncEditor();
              rememberCaret();
            }}
            onKeyUp={rememberCaret}
            onMouseUp={rememberCaret}
            onBlur={rememberCaret}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              const remove = target.closest<HTMLElement>("[data-pill-remove]");
              if (!remove) return;
              event.preventDefault();
              remove.closest<HTMLElement>("[data-file-id]")?.remove();
              syncEditor();
              editorRef.current?.focus({ preventScroll: true });
            }}
            onPaste={(e) => {
              if (disabled) {
                e.preventDefault();
                return;
              }
              // Pasted screenshots arrive as clipboard files in most browsers,
              // but some deliver them only as items (kind === "file").
              const fromFiles = Array.from(e.clipboardData.files);
              const fromItems = Array.from(e.clipboardData.items)
                .filter((it) => it.kind === "file")
                .map((it) => it.getAsFile())
                .filter((f): f is File => f !== null);
              const dropped = fromFiles.length ? fromFiles : fromItems;
              if (dropped.length) {
                e.preventDefault();
                if (isLoading && !queueWhileBusy) return;
                void stage(dropped);
                return;
              }

              // A contentEditable element otherwise imports clipboard HTML,
              // which makes copied Markdown preview headings/lists appear as
              // rich Markdown-like content in chat. Keep the preview rendered,
              // but always insert its clipboard text as plain composer text.
              const plainText = e.clipboardData.getData("text/plain");
              e.preventDefault();
              const nextRange = insertPlainText(e.currentTarget, plainText, caretRangeRef.current);
              if (nextRange) caretRangeRef.current = nextRange.cloneRange();
              syncEditor();
            }}
            onKeyDown={(e) => {
              if (dashboardAddOptions && !disabled && !isLoading && e.key === "@" && !parsedPrompt().trim() && !e.nativeEvent.isComposing) {
                e.preventDefault();
                setContextRequest(value => value + 1);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
            className={cn(
              "max-h-40 min-h-[48px] select-text whitespace-pre-wrap overflow-y-auto px-3.5 py-3 text-sm leading-relaxed text-fg outline-none",
              variant === "dashboard" && "max-h-64 min-h-32 px-5 py-5 text-base",
              disabled && "cursor-not-allowed",
            )}
          />
          {isEmpty && (
            <span
              className={cn(
                "pointer-events-none absolute left-3.5 top-3 text-sm text-fg-subtle",
                variant === "dashboard" && "left-5 top-5 text-base",
              )}
            >
              {isLoading ? (queueWhileBusy ? "Queue a follow-up edit…" : loadingLabel ?? "AI is working on your website…") : placeholder}
            </span>
          )}
        </div>

        <div
          className={cn(
            "flex items-center justify-between gap-1 px-2 pb-2 sm:gap-2",
            variant === "dashboard"
              ? "px-3 pb-3 sm:px-4 sm:pb-4"
              : "",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1",
              "overflow-visible",
            )}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void stage(e.target.files);
                e.target.value = "";
              }}
            />
            {variant === "dashboard" ? (
              <>
              {dashboardAddOptions && <DashboardAddMenu key={dashboardAddOptions.workspaceId} {...dashboardAddOptions}
                onAttach={() => fileInputRef.current?.click()} contextRequest={contextRequest} disabled={disabled || isLoading} />}
              <DashboardPromptTools
                model={model}
                onModelChange={changeModel}
                hasGeminiKey={hasGeminiKey}
                hasOpenAIKey={hasOpenAIKey}
                hasOpenCodeKey={hasOpenCodeKey}
                hasOllamaKey={hasOllamaKey}
                hasDeepSeekKey={hasDeepSeekKey}
                apiKeys={keys}
                selectedKeyId={selectedKeyId}
                onKeySelect={setSelectedKeyId}
                onManageKeys={() => openKeySettings("list")}
                onAddKey={() => openKeySettings("add")}
                folders={folders}
                selectedFolderId={selectedFolderId}
                onFolderSelect={onFolderSelect ?? (() => {})}
                onCreateFolder={onCreateFolder ?? (() => Promise.resolve(null))}
                disabled={disabled || isLoading}
              />
              </>
            ) : (
              <>
                <Tooltip label="Attach files">
                  <button
                    type="button"
                    aria-label="Attach files"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={disabled || isLoading}
                    className="grid size-8 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <Paperclip className="size-4" />
                  </button>
                </Tooltip>
                <ModelSelector model={model} onChange={changeModel} placement="up" hasGeminiKey={hasGeminiKey} hasOpenAIKey={hasOpenAIKey} hasOpenCodeKey={hasOpenCodeKey} hasOllamaKey={hasOllamaKey} hasDeepSeekKey={hasDeepSeekKey} disabled={disabled || isLoading} />
                <UnifiedKeySelector
                  model={model}
                  apiKeys={keys}
                  selectedKeyId={selectedKeyId}
                  onKeySelect={setSelectedKeyId}
                  onAddKey={() => openKeySettings("add")}
                  onManageKeys={() => openKeySettings("list")}
                  placement="up"
                  disabled={disabled || isLoading}
                />
              </>
            )}
            <ReasoningSelector
              model={model}
              effort={reasoningEffort}
              onChange={changeReasoningEffort}
              placement={variant === "dashboard" ? "down" : "up"}
              disabled={disabled || isLoading}
            />
          </div>

          <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-1.5">
            <ModeSelector
              value={mode}
              onChange={changeMode}
              disabled={disabled || isLoading}
              placement={variant === "dashboard" ? "down" : "up"}
              align="end"
            />
            {isLoading && onStop && (
              <Tooltip label="Stop generating">
                <button
                  type="button"
                  aria-label="Stop generating"
                  onClick={onStop}
                  className="grid size-8 place-items-center rounded-md bg-surface-3 text-fg transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <Square className="size-3.5 fill-current" />
                </button>
              </Tooltip>
            )}
            {(!isLoading || !onStop || queueWhileBusy) && (submitLabel ? (
              <button
                type="button"
                onClick={() => void submit()}
                disabled={disabled || isLoading || contextPending || (isEmpty && files.length === 0 && !canSendWithoutPrompt)}
                className="inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-brand px-2 text-xs font-medium text-brand-fg transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas sm:h-9 sm:gap-2 sm:px-4 sm:text-sm"
              >
                {isLoading ? (loadingLabel ?? submitLabel) : submitLabel}
                {!isLoading && <ArrowRight className="size-4" />}
              </button>
            ) : (
              <Tooltip label={isLoading && queueWhileBusy ? "Queue message" : "Send message"}>
                <button
                  type="button"
                  aria-label={isLoading && queueWhileBusy ? "Queue message" : "Send message"}
                  onClick={() => void submit()}
                  disabled={disabled || (isLoading && !queueWhileBusy) || contextPending || (isEmpty && files.length === 0 && !canSendWithoutPrompt)}
                  className="grid size-8 place-items-center rounded-md bg-brand text-brand-fg transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                >
                  <ArrowUp className="size-4" />
                </button>
              </Tooltip>
            ))}
          </div>
        </div>
      </div>

      <ApiKeySettings
        initialView={keySettingsView}
        initialProvider={providerForModelId(model)}
        open={keySettingsOpen}
        onOpenChange={setKeySettingsOpen}
        keys={keys}
        loading={keysLoading}
        saving={keySaving}
        onAdd={async (input: ApiKeyInput) => {
          setKeySaving(true);
          const ok = await addApiKey(input);
          setKeySaving(false);
          if (ok) await loadKeys();
          return ok;
        }}
        onRemove={async (id) => {
          const ok = await removeApiKey(id);
          if (ok) await loadKeys();
          return ok;
        }}
        onSetDefault={async (id) => {
          const ok = await setDefaultApiKey(id);
          if (ok) await loadKeys();
          return ok;
        }}
      />
      <Dialog open={planDecisionOpen} onOpenChange={setPlanDecisionOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Switch to Build mode?</DialogTitle>
            <DialogDescription>
              {hasReadyPlan
                ? "A plan is ready. Approve it to start building, or skip it and return to Plan mode to create a different plan."
                : "Planning is still in progress. Skip it to remove the current planning session and return to Plan mode."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="sm:justify-between">
            <button type="button" onClick={() => resolveReadyPlan("skip")} className="rounded-md px-3 py-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg">
              Skip plan
            </button>
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={() => setPlanDecisionOpen(false)} className="rounded-md px-3 py-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg">
                Keep planning
              </button>
              {hasReadyPlan && onApprovePlan ? (
                <button type="button" onClick={() => resolveReadyPlan("approve")} className="rounded-md bg-brand px-4 py-2 text-sm font-semibold text-brand-fg transition-colors hover:bg-brand-hover">
                  Approve &amp; build
                </button>
              ) : null}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
});
