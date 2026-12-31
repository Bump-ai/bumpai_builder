"use client";

import * as React from "react";
import { ArrowLeft, Bot, Check, ChevronRight, Lock } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { DEFAULT_MODEL_LABEL, GEMINI_BYOK_MODELS, NATIVE_DEEPSEEK_FLASH, OPENCODE_DEEPSEEK_FLASH, OPENAI_BYOK_MODELS, PLATFORM_MODELS } from "@/lib/builder/platform-models";
import { CompactSelectorTrigger } from "./compact-selector-trigger";

export const BUMP_PLATFORM_MODELS = [...PLATFORM_MODELS];
export const OPENCODE_MODELS = [
  { id: "grok-4.5", label: "Grok 4.5" },
  { id: "gpt-5.6-luna", label: "GPT 5.6 Luna" },
  { id: "glm-5.3", label: "GLM-5.3" },
  { id: "glm-5.2", label: "GLM-5.2" },
  { id: "glm-5.1", label: "GLM-5.1" },
  { id: "kimi-k3", label: "Kimi K3" },
  { id: "kimi-k2.7-code", label: "Kimi K2.7 Code" },
  { id: "kimi-k2.6", label: "Kimi K2.6" },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
  OPENCODE_DEEPSEEK_FLASH,
  { id: "mimo-v2.5", label: "MiMo-V2.5" },
  { id: "mimo-v2.5-pro", label: "MiMo-V2.5-Pro" },
  { id: "minimax-m3", label: "MiniMax M3" },
  { id: "minimax-m2.7", label: "MiniMax M2.7" },
  { id: "minimax-m2.5", label: "MiniMax M2.5" },
  { id: "qwen3.8-max", label: "Qwen3.8 Max" },
  { id: "qwen3.7-max", label: "Qwen3.7 Max" },
  { id: "qwen3.7-plus", label: "Qwen3.7 Plus" },
  { id: "qwen3.6-plus", label: "Qwen3.6 Plus" },
  { id: "hy3", label: "Hy3" },
];
export const OLLAMA_MODELS = [
  { id: "ollama:glm-5.2", label: "GLM-5.2" },
  { id: "ollama:deepseek-v4-pro:preview", label: "DeepSeek V4 Pro Preview" },
  { id: "ollama:minimax-m2.7", label: "MiniMax M2.7" },
  { id: "ollama:qwen3.5:397b", label: "Qwen3.5 397B" },
  { id: "ollama:kimi-k2.6", label: "Kimi K2.6" },
  { id: "ollama:deepseek-v4-flash:0731", label: "DeepSeek V4 Flash 0731" },
  { id: "ollama:gemma4:31b", label: "Gemma 4 31B" },
  { id: "ollama:nemotron-3-ultra", label: "Nemotron 3 Ultra" },
  { id: "ollama:nemotron-3-super", label: "Nemotron 3 Super" },
  { id: "ollama:deepseek-v4-flash:preview", label: "DeepSeek V4 Flash Preview" },
  { id: "ollama:nemotron-3-nano:30b", label: "Nemotron 3 Nano 30B" },
  { id: "ollama:deepseek-v4-pro:0813", label: "DeepSeek V4 Pro 0813" },
  { id: "ollama:gpt-oss:120b", label: "GPT-OSS 120B" },
  { id: "ollama:mistral-large-3:675b", label: "Mistral Large 3 675B" },
  { id: "ollama:glm-5.1", label: "GLM-5.1" },
  { id: "ollama:kimi-k2.7-code", label: "Kimi K2.7 Code" },
  { id: "ollama:kimi-k3", label: "Kimi K3" },
  { id: "ollama:minimax-m3", label: "MiniMax M3" },
  { id: "ollama:gpt-oss:20b", label: "GPT-OSS 20B" },
];
export const DEEPSEEK_MODELS = [
  NATIVE_DEEPSEEK_FLASH,
  { id: "deepseek:deepseek-v4-pro", label: "DeepSeek V4 Pro" },
];

type ModelGroupKey = "bump-ai" | "openai" | "gemini" | "opencode-go" | "ollama" | "deepseek";

export function getModelLabel(model: string): string {
  return BUMP_PLATFORM_MODELS.find((candidate) => candidate.id === model)?.label
    ?? OPENAI_BYOK_MODELS.find((candidate) => candidate.id === model)?.label
    ?? GEMINI_BYOK_MODELS.find((candidate) => candidate.id === model)?.label
    ?? OPENCODE_MODELS.find((candidate) => candidate.id === model)?.label
    ?? OLLAMA_MODELS.find((candidate) => candidate.id === model)?.label
    ?? DEEPSEEK_MODELS.find((candidate) => candidate.id === model)?.label
    ?? DEFAULT_MODEL_LABEL;
}

/** Model picker (docs: ModelSelector). OpenCode models require a BYOK key. */
export function ModelSelector({
  model,
  onChange,
  placement = "down",
  hasGeminiKey = false,
  hasOpenAIKey = false,
  hasOpenCodeKey = false,
  hasOllamaKey = false,
  hasDeepSeekKey = false,
  disabled = false,
  showLabel = false,
}: {
  model: string;
  onChange: (m: string) => void;
  placement?: "up" | "down";
  hasGeminiKey?: boolean;
  hasOpenAIKey?: boolean;
  hasOpenCodeKey?: boolean;
  hasOllamaKey?: boolean;
  hasDeepSeekKey?: boolean;
  disabled?: boolean;
  showLabel?: boolean;
}) {
  const current = getModelLabel(model);
  const [open, setOpen] = React.useState(false);
  const [mobileGroup, setMobileGroup] = React.useState<ModelGroupKey | null>(null);
  const [modelSearch, setModelSearch] = React.useState<Record<ModelGroupKey, string>>({
    "bump-ai": "",
    openai: "",
    gemini: "",
    "opencode-go": "",
    ollama: "",
    deepseek: "",
  });
  const setGroupSearch = (group: ModelGroupKey, value: string) => {
    setModelSearch((currentSearch) => ({ ...currentSearch, [group]: value }));
  };
  const filterModels = <T extends { label: string }>(models: T[], group: ModelGroupKey) => {
    const searchTerm = modelSearch[group].trim().toLowerCase();
    return searchTerm ? models.filter((candidate) => candidate.label.toLowerCase().includes(searchTerm)) : models;
  };
  const modelGroups: Array<{
    key: ModelGroupKey;
    label: string;
    models: Array<{ id: string; label: string }>;
    hasKey: boolean;
    detail: string;
  }> = [
    { key: "bump-ai", label: "Bump AI", models: BUMP_PLATFORM_MODELS, hasKey: true, detail: "Platform models" },
    { key: "openai", label: "OpenAI API", models: OPENAI_BYOK_MODELS, hasKey: hasOpenAIKey, detail: hasOpenAIKey ? "BYOK models" : "Requires an OpenAI API key" },
    { key: "gemini", label: "Gemini API", models: [...GEMINI_BYOK_MODELS], hasKey: hasGeminiKey, detail: hasGeminiKey ? "BYOK models" : "Requires a Gemini API key" },
    { key: "opencode-go", label: "OpenCode Go", models: OPENCODE_MODELS, hasKey: hasOpenCodeKey, detail: hasOpenCodeKey ? "BYOK models" : "Requires an OpenCode key" },
    { key: "ollama", label: "Ollama", models: OLLAMA_MODELS, hasKey: hasOllamaKey, detail: hasOllamaKey ? "Cloud BYOK models" : "Requires an Ollama key" },
    { key: "deepseek", label: "DeepSeek", models: DEEPSEEK_MODELS, hasKey: hasDeepSeekKey, detail: hasDeepSeekKey ? "BYOK models" : "Requires a DeepSeek key" },
  ];
  const activeMobileGroup = modelGroups.find((group) => group.key === mobileGroup) ?? null;

  return (
    <div className="relative inline-flex shrink-0">
      <DropdownMenu
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setMobileGroup(null);
        }}
      >
        <DropdownMenuTrigger asChild disabled={disabled}>
          <CompactSelectorTrigger
            icon={<Bot />}
            label={current}
            showLabel={showLabel}
            aria-label={`Select AI model: ${current}`}
            disabled={disabled}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={placement === "up" ? "top" : "bottom"}
          align="start"
          collisionPadding={12}
          className="max-sm:w-[calc(100vw-1.5rem)] max-sm:min-w-0 sm:min-w-56"
        >
        <div className="sm:hidden">
          <DropdownMenuLabel className="border-b border-line pb-2">
            <span className="block text-[10px] uppercase tracking-wide">Current model</span>
            <span className="mt-0.5 block text-sm font-semibold text-fg">{current}</span>
          </DropdownMenuLabel>

          {activeMobileGroup ? (
            <>
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  setMobileGroup(null);
                }}
              >
                <ArrowLeft />
                <span className="flex-1">All model providers</span>
              </DropdownMenuItem>
              <DropdownMenuLabel>{activeMobileGroup.label}</DropdownMenuLabel>
              <ModelSearchInput
                value={modelSearch[activeMobileGroup.key]}
                onChange={(value) => setGroupSearch(activeMobileGroup.key, value)}
              />
              {filterModels(activeMobileGroup.models, activeMobileGroup.key).map((candidate) => (
                <DropdownMenuItem
                  key={candidate.id}
                  disabled={!activeMobileGroup.hasKey}
                  onSelect={() => activeMobileGroup.hasKey && onChange(candidate.id)}
                  className={cn(model === candidate.id && "font-semibold text-fg")}
                >
                  {!activeMobileGroup.hasKey && <Lock className="text-fg-subtle" />}
                  <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
                  {model === candidate.id && <Check className="size-4 text-brand" />}
                </DropdownMenuItem>
              ))}
            </>
          ) : (
            modelGroups.map((group) => (
              <DropdownMenuItem
                key={group.key}
                onSelect={(event) => {
                  event.preventDefault();
                  setMobileGroup(group.key);
                }}
                className={cn(group.models.some((candidate) => candidate.id === model) && "bg-surface-3 text-fg")}
              >
                {group.hasKey ? <Bot /> : <Lock />}
                <span className="min-w-0 flex flex-1 flex-col">
                  <span className="truncate">{group.label}</span>
                  <span className="truncate text-[11px] font-normal text-fg-subtle">{group.detail}</span>
                </span>
                <ChevronRight />
              </DropdownMenuItem>
            ))
          )}
        </div>

        <div className="hidden sm:block">
          {modelGroups.map((group) => {
            const selected = group.models.some((candidate) => candidate.id === model);
            return (
              <DropdownMenuSub key={group.key}>
                <DropdownMenuSubTrigger className={cn(selected && "font-semibold text-fg")}>
                  {group.hasKey ? <span className="size-4 shrink-0" aria-hidden="true" /> : <Lock className="size-4 shrink-0 text-fg-subtle" />}
                  <span className="flex-1">
                    {group.label} {!group.hasKey && <span className="text-[11px] font-normal text-fg-subtle">· requires key</span>}
                  </span>
                  {selected && <Check className="size-4 text-brand" />}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent align="end" className="max-h-[min(32rem,calc(100vh-2rem))] overflow-y-auto">
                  <ModelSearchInput value={modelSearch[group.key]} onChange={(value) => setGroupSearch(group.key, value)} />
                  {filterModels(group.models, group.key).map((candidate) => (
                    <DropdownMenuItem
                      key={candidate.id}
                      disabled={!group.hasKey}
                      onSelect={() => onChange(candidate.id)}
                      className={cn(model === candidate.id && "font-semibold text-fg")}
                    >
                      {!group.hasKey && <Lock className="size-3.5 shrink-0 text-fg-subtle" />}
                      <span className="flex-1">{candidate.label}</span>
                      {model === candidate.id && <Check className="size-4 text-brand" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            );
          })}
        </div>
        </DropdownMenuContent>
      </DropdownMenu>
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
