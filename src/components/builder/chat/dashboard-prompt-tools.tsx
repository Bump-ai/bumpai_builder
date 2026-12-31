"use client";

import * as React from "react";
import {
  Bot,
  Check,
  ChevronRight,
  Folder as FolderIcon,
  FolderPlus,
  KeyRound,
  LoaderCircle,
  Lock,
  Plus,
  Settings2,
  X,
} from "lucide-react";
import type { ApiKey, Folder as ProjectFolder } from "@/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { getModelAccessRequirement } from "@/lib/builder/model-access";
import { GEMINI_BYOK_MODELS, OPENAI_BYOK_MODELS } from "@/lib/builder/platform-models";
import { cn } from "@/lib/utils";
import {
  DEEPSEEK_MODELS,
  BUMP_PLATFORM_MODELS,
  OLLAMA_MODELS,
  OPENCODE_MODELS,
  getModelLabel,
} from "./model-selector";
import { providerForModel, providerLabel, UnifiedKeySelector } from "./unified-key-selector";

type Panel = "root" | "models" | "keys" | "folders";
type ModelGroupKey = "bump-ai" | "openai" | "gemini" | "opencode-go" | "ollama" | "deepseek";

interface DashboardPromptToolsProps {
  model: string;
  onModelChange: (model: string) => void;
  hasGeminiKey: boolean;
  hasOpenAIKey: boolean;
  hasOpenCodeKey: boolean;
  hasOllamaKey: boolean;
  hasDeepSeekKey: boolean;
  apiKeys: ApiKey[];
  selectedKeyId: string | null;
  onKeySelect: (id: string | null) => void;
  onManageKeys: () => void;
  onAddKey: () => void;
  folders: ProjectFolder[];
  selectedFolderId: string | null;
  onFolderSelect: (folderId: string | null) => void;
  onCreateFolder: (
    name: string,
    visibility: "workspace" | "personal",
  ) => Promise<ProjectFolder | null>;
  disabled?: boolean;
}

function MenuButton({
  icon,
  label,
  detail,
  selected,
  active,
  showArrow,
  disabled,
  onHover,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  detail?: string;
  selected?: boolean;
  active?: boolean;
  showArrow?: boolean;
  disabled?: boolean;
  onHover?: (target: HTMLButtonElement) => void;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseEnter={(event) => onHover?.(event.currentTarget)}
      onFocus={(event) => onHover?.(event.currentTarget)}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-fg-muted outline-none transition-colors",
        "hover:bg-surface-3 hover:text-fg focus-visible:bg-surface-3 focus-visible:text-fg focus-visible:ring-2 focus-visible:ring-brand",
        "disabled:cursor-not-allowed disabled:opacity-45",
        (selected || active) && "bg-surface-3 font-medium text-fg",
      )}
    >
      <span className={cn("grid size-7 shrink-0 place-items-center rounded-md text-fg-subtle [&_svg]:size-4", icon ? "bg-surface-3" : "bg-transparent")}>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {detail && <span className="block truncate text-[11px] font-normal text-fg-subtle">{detail}</span>}
      </span>
      {selected ? (
        <Check className="size-4 shrink-0 text-brand" />
      ) : showArrow ? (
        <ChevronRight className="size-4 shrink-0 text-fg-subtle" />
      ) : null}
    </button>
  );
}

function PanelHeader({ title }: { title: string }) {
  return (
    <div className="mb-1 flex h-8 items-center px-2.5">
      <span className="text-sm font-semibold text-fg">{title}</span>
    </div>
  );
}

function ModelSearchInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="sticky top-0 z-10 bg-surface-2 px-2 pb-2 pt-1">
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.stopPropagation()}
        placeholder="Search models"
        aria-label="Search models"
        className="h-8 w-full rounded-md border border-line bg-field px-2.5 text-xs text-fg outline-none placeholder:text-fg-subtle focus:border-brand focus:ring-2 focus:ring-brand/20"
      />
    </div>
  );
}

function SelectionChip({
  icon,
  label,
  resetLabel,
  onReset,
  dismissible = true,
}: {
  icon: React.ReactNode;
  label: string;
  resetLabel?: string;
  onReset?: () => void;
  dismissible?: boolean;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const chipRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const collapseWhenClickingElsewhere = (event: PointerEvent) => {
      if (chipRef.current?.contains(event.target as Node)) return;
      setExpanded(false);
      chipRef.current?.blur();
    };
    document.addEventListener("pointerdown", collapseWhenClickingElsewhere);
    return () => document.removeEventListener("pointerdown", collapseWhenClickingElsewhere);
  }, []);

  const toggleExpanded = () => {
    setExpanded((current) => !current);
  };

  return (
    <div
      ref={chipRef}
      className="relative inline-flex shrink-0"
    >
      {expanded && (
        <span
          role="status"
          className="pointer-events-none absolute bottom-[calc(100%+0.375rem)] left-1/2 z-50 max-w-40 -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-surface-2 px-2 py-1 text-[11px] font-medium text-fg shadow-overlay sm:hidden"
        >
          {label}
        </span>
      )}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={`${label}. ${expanded ? "Hide label" : "Show label"}`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          toggleExpanded();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggleExpanded();
        }}
        className="group/chip inline-flex h-8 max-w-44 items-center overflow-hidden rounded-md border border-line bg-surface-2 text-xs font-medium text-fg-muted transition-[max-width,background-color,color] duration-200 hover:bg-surface-3 hover:text-fg focus-within:bg-surface-3 focus-within:text-fg"
        title={label}
      >
        <span className="grid size-7 shrink-0 place-items-center [&_svg]:size-3.5 sm:size-8">{icon}</span>
        <span className="max-w-0 truncate whitespace-nowrap opacity-0 transition-[max-width,opacity] duration-200 sm:group-hover/chip:max-w-28 sm:group-hover/chip:pr-1.5 sm:group-hover/chip:opacity-100 sm:group-focus-within/chip:max-w-28 sm:group-focus-within/chip:pr-1.5 sm:group-focus-within/chip:opacity-100">
          {label}
        </span>
        {dismissible && (
          <button
            type="button"
            aria-label={resetLabel}
            onClick={onReset}
            className="grid size-0 shrink-0 place-items-center overflow-hidden rounded text-fg-subtle opacity-0 transition-[width,height,margin,opacity] hover:bg-surface-4 hover:text-fg sm:group-hover/chip:mr-1 sm:group-hover/chip:size-5 sm:group-hover/chip:opacity-100 sm:group-focus-within/chip:mr-1 sm:group-focus-within/chip:size-5 sm:group-focus-within/chip:opacity-100 focus-visible:mr-1 focus-visible:size-5 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
          >
            <X className="size-3" />
          </button>
        )}
      </div>
    </div>
  );
}

export function DashboardPromptTools({
  model,
  onModelChange,
  hasGeminiKey,
  hasOpenAIKey,
  hasOpenCodeKey,
  hasOllamaKey,
  hasDeepSeekKey,
  apiKeys,
  selectedKeyId,
  onKeySelect,
  onManageKeys,
  onAddKey,
  folders,
  selectedFolderId,
  onFolderSelect,
  onCreateFolder,
  disabled = false,
}: DashboardPromptToolsProps) {
  const [open, setOpen] = React.useState(false);
  const [panel, setPanel] = React.useState<Panel>("root");
  const [modelGroupPanel, setModelGroupPanel] = React.useState<ModelGroupKey | null>(null);
  const [modelGroupTop, setModelGroupTop] = React.useState<number | null>(null);
  const [modelSearch, setModelSearch] = React.useState<Record<ModelGroupKey, string>>({
    "bump-ai": "",
    openai: "",
    gemini: "",
    "opencode-go": "",
    ollama: "",
    deepseek: "",
  });
  const [folderGroupPanel, setFolderGroupPanel] = React.useState<"workspace" | "personal" | null>(null);
  const [creatingFolder, setCreatingFolder] = React.useState(false);
  const [savingFolder, setSavingFolder] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState("");
  const [folderError, setFolderError] = React.useState("");
  const [visibleSelections, setVisibleSelections] = React.useState({
    model: true,
    key: true,
  });
  const provider = providerForModel(model);
  const { requiresUserKey } = getModelAccessRequirement(model);
  const relevantKeys = requiresUserKey ? apiKeys.filter((key) => key.provider === provider) : [];
  const selectedKey = selectedKeyId
    ? relevantKeys.find((key) => key.id === selectedKeyId) ?? null
    : null;
  const providerKeyLabel = providerLabel(provider);
  const modelGroups = {
    "bump-ai": { title: "Bump AI", models: BUMP_PLATFORM_MODELS, hasKey: true },
    openai: { title: "OpenAI API", models: OPENAI_BYOK_MODELS, hasKey: hasOpenAIKey },
    gemini: { title: "Gemini API", models: GEMINI_BYOK_MODELS, hasKey: hasGeminiKey },
    "opencode-go": { title: "OpenCode Go", models: OPENCODE_MODELS, hasKey: hasOpenCodeKey },
    ollama: { title: "Ollama", models: OLLAMA_MODELS, hasKey: hasOllamaKey },
    deepseek: { title: "DeepSeek", models: DEEPSEEK_MODELS, hasKey: hasDeepSeekKey },
  } as const;
  const activeModelGroup = modelGroupPanel ? modelGroups[modelGroupPanel] : null;
  const selectedFolder = folders.find((folder) => folder.id === selectedFolderId);
  const selectedIsPrivate = selectedFolder?.visibility === "personal";

  const close = () => {
    setOpen(false);
    setPanel("root");
    setModelGroupPanel(null);
    setModelGroupTop(null);
    setModelSearch({ "bump-ai": "", openai: "", gemini: "", "opencode-go": "", ollama: "", deepseek: "" });
    setFolderGroupPanel(null);
    setCreatingFolder(false);
    setSavingFolder(false);
    setNewFolderName("");
    setFolderError("");
  };

  return (
    <div className="flex min-w-0 items-center gap-0.5 sm:gap-1.5">
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setPanel("root");
                    setModelGroupPanel(null);
                    setModelGroupTop(null);
            setFolderGroupPanel(null);
            setCreatingFolder(false);
            setSavingFolder(false);
            setNewFolderName("");
            setFolderError("");
          }
        }}
      >
        <Tooltip label={open ? "Close options" : "Configure build"}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={open ? "Close creation options" : "Open creation options"}
              aria-expanded={open}
              disabled={disabled}
              className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-surface-2 text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50 sm:size-9"
            >
              <Settings2 className="size-4" />
            </button>
          </PopoverTrigger>
        </Tooltip>

        <PopoverContent
          align="start"
          side="bottom"
          sideOffset={10}
          collisionPadding={12}
          className="relative w-[min(19rem,calc(100vw-1.5rem))] overflow-visible p-1.5"
        >
          <div className="space-y-0.5">
              <MenuButton
                icon={<Bot />}
                label="Models"
                detail={getModelLabel(model)}
                active={panel === "models"}
                showArrow
                onHover={() => {
                  setPanel("models");
                  setModelGroupPanel(null);
                  setModelGroupTop(null);
                  setFolderGroupPanel(null);
                }}
                onClick={() => {
                  setPanel("models");
                  setModelGroupPanel(null);
                  setModelGroupTop(null);
                }}
              />
              <MenuButton
                icon={<KeyRound />}
                label="API key"
                detail={selectedKey?.label ?? (!requiresUserKey ? "Platform Key" : `Select ${providerKeyLabel} key`)}
                active={panel === "keys"}
                showArrow
                onHover={() => {
                  setPanel("keys");
                  setModelGroupPanel(null);
                  setFolderGroupPanel(null);
                }}
                onClick={() => setPanel("keys")}
              />
              <MenuButton
                icon={selectedIsPrivate ? <Lock /> : <FolderIcon />}
                label="Folder"
                detail={selectedFolder?.name ?? "No folder"}
                active={panel === "folders"}
                showArrow
                onHover={() => {
                  setPanel("folders");
                  setModelGroupPanel(null);
                }}
                onClick={() => setPanel("folders")}
              />
            </div>

            {panel !== "root" && (
              <div
                className={cn(
                  "absolute left-[calc(100%+6px)] z-10 w-[min(19rem,calc(100vw-1.5rem))] rounded-lg border border-line bg-surface-2 p-1.5 shadow-overlay",
                  "max-sm:left-0 max-sm:top-[calc(100%+6px)]",
                  panel === "folders" || panel === "models" ? "overflow-visible" : "max-h-96 overflow-y-auto",
                  panel === "models" && "sm:top-0",
                  panel === "keys" && "sm:top-[46px]",
                  panel === "folders" && "sm:top-[92px]",
                )}
              >
          {panel === "models" && (
            <div>
              <PanelHeader title="Models" />
              <MenuButton
                icon={<Bot />}
                label="Bump AI"
                detail="Platform models"
                active={modelGroupPanel === "bump-ai" || (modelGroupPanel === null && BUMP_PLATFORM_MODELS.some((candidate) => candidate.id === model))}
                showArrow
                onHover={(target) => {
                  setModelGroupPanel("bump-ai");
                  setModelGroupTop(target.offsetTop);
                }}
                onClick={() => setModelGroupPanel("bump-ai")}
              />
              <MenuButton
                icon={hasOpenAIKey ? <Bot /> : <Lock />}
                label="OpenAI API"
                detail={hasOpenAIKey ? "BYOK models" : "Requires an OpenAI API key"}
                active={modelGroupPanel === "openai" || (modelGroupPanel === null && OPENAI_BYOK_MODELS.some(candidate => candidate.id === model))}
                showArrow
                onHover={(target) => {
                  setModelGroupPanel("openai");
                  setModelGroupTop(target.offsetTop);
                }}
                onClick={() => setModelGroupPanel("openai")}
              />
              <MenuButton
                icon={hasGeminiKey ? <Bot /> : <Lock />}
                label="Gemini API"
                detail={hasGeminiKey ? "BYOK models" : "Requires a Gemini API key"}
                active={modelGroupPanel === "gemini" || (modelGroupPanel === null && GEMINI_BYOK_MODELS.some((candidate) => candidate.id === model))}
                showArrow
                onHover={(target) => {
                  setModelGroupPanel("gemini");
                  setModelGroupTop(target.offsetTop);
                }}
                onClick={() => setModelGroupPanel("gemini")}
              />
              <MenuButton
                icon={hasOpenCodeKey ? <Bot /> : <Lock />}
                label="OpenCode Go"
                detail={hasOpenCodeKey ? "BYOK models" : "Requires an OpenCode key"}
                active={modelGroupPanel === "opencode-go" || (modelGroupPanel === null && OPENCODE_MODELS.some((candidate) => candidate.id === model))}
                showArrow
                onHover={(target) => {
                  setModelGroupPanel("opencode-go");
                  setModelGroupTop(target.offsetTop);
                }}
                onClick={() => setModelGroupPanel("opencode-go")}
              />
              <MenuButton
                icon={hasOllamaKey ? <Bot /> : <Lock />}
                label="Ollama"
                detail={hasOllamaKey ? "Cloud BYOK models" : "Requires an Ollama key"}
                active={modelGroupPanel === "ollama" || (modelGroupPanel === null && OLLAMA_MODELS.some((candidate) => candidate.id === model))}
                showArrow
                onHover={(target) => {
                  setModelGroupPanel("ollama");
                  setModelGroupTop(target.offsetTop);
                }}
                onClick={() => setModelGroupPanel("ollama")}
              />
              <MenuButton
                icon={hasDeepSeekKey ? <Bot /> : <Lock />}
                label="DeepSeek"
                detail={hasDeepSeekKey ? "BYOK models" : "Requires a DeepSeek key"}
                active={modelGroupPanel === "deepseek" || (modelGroupPanel === null && DEEPSEEK_MODELS.some((candidate) => candidate.id === model))}
                showArrow
                onHover={(target) => {
                  setModelGroupPanel("deepseek");
                  setModelGroupTop(target.offsetTop);
                }}
                onClick={() => setModelGroupPanel("deepseek")}
              />

              {activeModelGroup && (
                <div
                  className={cn(
                    "absolute left-[calc(100%+6px)] z-20 max-h-96 w-[min(19rem,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-line bg-surface-2 p-1.5 shadow-overlay",
                    "max-sm:left-0 max-sm:top-[calc(100%+6px)]",
                    "top-0",
                  )}
                  style={{ top: modelGroupTop ?? 0 }}
                >
                  <PanelHeader title={activeModelGroup.title} />
                  <ModelSearchInput
                    value={modelSearch[modelGroupPanel!]}
                    onChange={(value) => {
                      const group = modelGroupPanel!;
                      setModelSearch((currentSearch) => ({ ...currentSearch, [group]: value }));
                    }}
                  />
                  {activeModelGroup.models
                    .filter((candidate) => candidate.label.toLowerCase().includes(modelSearch[modelGroupPanel!].trim().toLowerCase()))
                    .map((candidate) => (
                    <MenuButton
                      key={candidate.id}
                      icon={activeModelGroup.hasKey ? null : <Lock />}
                      label={candidate.label}
                      selected={model === candidate.id}
                      disabled={!activeModelGroup.hasKey}
                      onClick={() => {
                        onModelChange(candidate.id);
                        setVisibleSelections((current) => ({ ...current, model: true }));
                        close();
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {panel === "keys" && (
            <div>
              <PanelHeader title="API key" />
              {!requiresUserKey && (
                <MenuButton
                  icon={<KeyRound />}
                  label="Platform Key"
                  detail="Uses Bump AI's key · no setup"
                  selected={!selectedKeyId}
                  onClick={() => {
                    onKeySelect(null);
                    setVisibleSelections((current) => ({ ...current, key: true }));
                    close();
                  }}
                />
              )}
              {relevantKeys.map((key) => (
                <MenuButton
                  key={key.id}
                  icon={<KeyRound />}
                  label={key.label}
                  selected={selectedKeyId === key.id}
                  onClick={() => {
                    onKeySelect(key.id);
                    setVisibleSelections((current) => ({ ...current, key: true }));
                    close();
                  }}
                />
              ))}
              <div className="my-1 h-px bg-line" />
              <MenuButton
                icon={<Plus />}
                label="Add API key"
                onClick={() => {
                  close();
                  onAddKey();
                }}
              />
              <MenuButton
                icon={<Settings2 />}
                label="Manage keys"
                onClick={() => {
                  close();
                  onManageKeys();
                }}
              />
            </div>
          )}

          {panel === "folders" && (
            <div>
              <PanelHeader title="Choose folder" />
              <MenuButton
                icon={<FolderIcon />}
                label="No folder"
                detail="At the workspace root"
                selected={!selectedFolder}
                onClick={() => { onFolderSelect(null); close(); }}
              />
              <MenuButton
                icon={<FolderIcon />}
                label="Workspace folders"
                active={
                  folderGroupPanel === "workspace" ||
                  (folderGroupPanel === null && Boolean(selectedFolder) && !selectedIsPrivate)
                }
                showArrow
                onHover={() => {
                  setFolderGroupPanel("workspace");
                  setCreatingFolder(false);
                  setNewFolderName("");
                  setFolderError("");
                }}
                onClick={() => setFolderGroupPanel("workspace")}
              />
              <MenuButton
                icon={<Lock />}
                label="Personal folders"
                active={
                  folderGroupPanel === "personal" ||
                  (folderGroupPanel === null && selectedIsPrivate)
                }
                showArrow
                onHover={() => {
                  setFolderGroupPanel("personal");
                  setCreatingFolder(false);
                  setNewFolderName("");
                  setFolderError("");
                }}
                onClick={() => setFolderGroupPanel("personal")}
              />
              {folderGroupPanel && (
                <div
                  className={cn(
                    "absolute left-[calc(100%+6px)] z-20 max-h-96 w-[min(19rem,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-line bg-surface-2 p-1.5 shadow-overlay",
                    "max-sm:left-0 max-sm:top-[calc(100%+6px)]",
                    folderGroupPanel === "workspace" ? "top-[80px]" : "top-[116px]",
                  )}
                >
                  <PanelHeader title={folderGroupPanel === "workspace" ? "Workspace folders" : "Personal folders"} />
                  {folders
                    .filter(
                      (folder) => (folder.visibility ?? "workspace") === folderGroupPanel,
                    )
                    .map((folder) => (
                      <MenuButton
                        key={folder.id}
                        icon={folderGroupPanel === "workspace" ? <FolderIcon /> : <Lock />}
                        label={folder.name}
                        detail={folderGroupPanel === "workspace" ? "Workspace folder" : "Personal folder"}
                        selected={selectedFolderId === folder.id}
                        onClick={() => {
                          onFolderSelect(folder.id);
                          close();
                        }}
                      />
                    ))}
                  <div className="my-1 h-px bg-line" />
                  {creatingFolder ? (
                    <form
                      className="space-y-2 p-1"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const name = newFolderName.trim();
                        if (!name) {
                          setFolderError("Enter a folder name.");
                          return;
                        }

                        setSavingFolder(true);
                        setFolderError("");
                        try {
                          const created = await onCreateFolder(
                            name,
                            folderGroupPanel,
                          );
                          if (!created) {
                            setFolderError("Could not create the folder.");
                            return;
                          }
                          onFolderSelect(created.id);
                          close();
                        } catch (error) {
                          setFolderError(
                            error instanceof Error ? error.message : "Could not create the folder.",
                          );
                        } finally {
                          setSavingFolder(false);
                        }
                      }}
                    >
                      <label className="block text-xs font-medium text-fg-muted" htmlFor="new-dashboard-folder">
                        New {folderGroupPanel} folder
                      </label>
                      <input
                        id="new-dashboard-folder"
                        autoFocus
                        value={newFolderName}
                        onChange={(event) => setNewFolderName(event.target.value)}
                        placeholder="Folder name"
                        disabled={savingFolder}
                        className="h-9 w-full rounded-md border border-line-strong bg-field px-3 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-60"
                      />
                      {folderError && (
                        <p className="text-xs text-danger-text">{folderError}</p>
                      )}
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={savingFolder}
                          onClick={() => {
                            setCreatingFolder(false);
                            setNewFolderName("");
                            setFolderError("");
                          }}
                          className="h-8 rounded-md px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingFolder}
                          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-fg transition-colors hover:bg-brand-hover disabled:opacity-60"
                        >
                          {savingFolder ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <Plus className="size-3.5" />
                          )}
                          Create
                        </button>
                      </div>
                    </form>
                  ) : (
                    <MenuButton
                      icon={<FolderPlus />}
                      label={`Create ${folderGroupPanel} folder`}
                      onClick={() => {
                        setCreatingFolder(true);
                        setFolderError("");
                      }}
                    />
                  )}
                </div>
              )}
            </div>
          )}
              </div>
            )}
        </PopoverContent>
      </Popover>

      <div className="flex min-w-0 items-center gap-0.5 overflow-visible sm:gap-1">
        {visibleSelections.model && (
          <SelectionChip
            icon={<Bot />}
            label={getModelLabel(model)}
            dismissible={false}
          />
        )}
        {visibleSelections.key && selectedKey ? (
          <SelectionChip
            icon={<KeyRound />}
            label={selectedKey.label}
            resetLabel="Reset API key"
            onReset={() => {
              onKeySelect(null);
              setVisibleSelections((current) => ({ ...current, key: false }));
            }}
          />
        ) : (
          <UnifiedKeySelector
            model={model}
            apiKeys={apiKeys}
            selectedKeyId={selectedKeyId}
            onKeySelect={(id) => {
              onKeySelect(id);
              setVisibleSelections((current) => ({ ...current, key: true }));
            }}
            onAddKey={onAddKey}
            onManageKeys={onManageKeys}
            disabled={disabled}
          />
        )}
        {selectedFolder && (
          <SelectionChip
            icon={selectedIsPrivate ? <Lock /> : <FolderIcon />}
            label={selectedFolder.name}
            resetLabel="Remove folder selection"
            onReset={() => onFolderSelect(null)}
          />
        )}
      </div>
    </div>
  );
}
