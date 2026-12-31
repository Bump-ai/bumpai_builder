"use client";

import * as React from "react";
import { Check, KeyRound, Plus, Settings2 } from "lucide-react";
import type { ApiKey, ApiKeyProvider } from "@/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getModelAccessRequirement, providerForModelId } from "@/lib/builder/model-access";
import { cn } from "@/lib/utils";
import { CompactSelectorTrigger } from "./compact-selector-trigger";

/** Provider that a given model draws its key from. */
export const providerForModel = providerForModelId;

export function providerLabel(provider: ApiKeyProvider): string {
  return {
    gemini: "Gemini",
    openai: "OpenAI",
    opencode: "OpenCode",
    ollama: "Ollama",
    deepseek: "DeepSeek",
  }[provider];
}

/**
 * API-key picker (docs: UnifiedKeySelector) — "Platform Key" (the default, no
 * setup) vs the user's stored BYOK keys, filtered by the current model's
 * provider, plus a "Manage keys" entry that opens ApiKeySettings.
 */
export function UnifiedKeySelector({
  model,
  apiKeys,
  selectedKeyId,
  onKeySelect,
  onAddKey,
  onManageKeys,
  placement = "down",
  disabled = false,
  showLabel = false,
}: {
  model: string;
  apiKeys: ApiKey[];
  selectedKeyId: string | null;
  onKeySelect: (id: string | null) => void;
  onAddKey: () => void;
  onManageKeys: () => void;
  placement?: "up" | "down";
  disabled?: boolean;
  showLabel?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const provider = providerForModel(model);
  const { requiresUserKey } = getModelAccessRequirement(model);
  const relevant = requiresUserKey ? apiKeys.filter((k) => k.provider === provider) : [];
  const selected = selectedKeyId ? relevant.find((k) => k.id === selectedKeyId) ?? null : null;
  const triggerLabel = selected ? selected.label : !requiresUserKey ? "Platform Key" : `Select ${providerLabel(provider)} key`;

  return (
    <div className="relative inline-flex shrink-0">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <CompactSelectorTrigger
            icon={<KeyRound />}
            label={triggerLabel}
            showLabel={showLabel}
            aria-label={`Select API key: ${triggerLabel}`}
            disabled={disabled}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={placement === "up" ? "top" : "bottom"}
          align="start"
          collisionPadding={12}
          className="max-sm:w-[calc(100vw-1.5rem)] max-sm:min-w-0 sm:min-w-56"
        >
        <DropdownMenuLabel className="border-b border-line pb-2 sm:hidden">
          <span className="block text-[10px] uppercase tracking-wide">Current key</span>
          <span className="mt-0.5 block text-sm font-semibold text-fg">{triggerLabel}</span>
        </DropdownMenuLabel>
        <DropdownMenuLabel>API key</DropdownMenuLabel>

        {!requiresUserKey && (
          <DropdownMenuItem onSelect={() => onKeySelect(null)} className={cn("items-start py-2.5", !selectedKeyId && "font-semibold text-fg")}>
            <KeyRound className="mt-0.5" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>Platform Key</span>
              <span className="whitespace-normal text-[11px] font-normal leading-4 text-fg-subtle">Uses Bump AI&apos;s key · no setup</span>
            </span>
            {!selectedKeyId && <Check className="mt-0.5 size-4 text-brand" />}
          </DropdownMenuItem>
        )}

        {relevant.length > 0 && (
          <>
            <DropdownMenuLabel>Your keys</DropdownMenuLabel>
            {relevant.map((k) => (
              <DropdownMenuItem
                key={k.id}
                onSelect={() => onKeySelect(k.id)}
                className={cn(selectedKeyId === k.id && "font-semibold text-fg")}
              >
                <KeyRound />
                <span className="flex flex-1 flex-col truncate">
                  <span className="truncate">{k.label}</span>
                  <span className="text-[11px] font-normal text-fg-subtle">Provider bills for model usage</span>
                </span>
                {selectedKeyId === k.id && <Check className="size-4 text-brand" />}
              </DropdownMenuItem>
            ))}
          </>
        )}

        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onAddKey}>
          <Plus />
          <span>Add API key</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onManageKeys}>
          <Settings2 />
          <span className="flex-1">Manage keys</span>
        </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
