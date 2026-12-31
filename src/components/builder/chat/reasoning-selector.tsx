"use client";

import { BrainCircuit } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { reasoningEffortForModel, reasoningEffortsForModel, type ReasoningEffort } from "@/lib/builder/reasoning-effort";
import { CompactSelectorTrigger } from "./compact-selector-trigger";

const choices = {
  low: { label: "Low", detail: "Faster responses and routine edits" },
  medium: { label: "Medium", detail: "More reasoning for involved changes" },
  high: { label: "High", detail: "More time for complex work" },
};

export function ReasoningSelector({ model, effort, onChange, placement, disabled }: {
  model: string;
  effort: ReasoningEffort;
  onChange: (value: ReasoningEffort) => void;
  placement: "up" | "down";
  disabled?: boolean;
}) {
  const efforts = reasoningEffortsForModel(model);
  const label = efforts.length ? choices[effort].label : "Model default";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <CompactSelectorTrigger icon={<BrainCircuit />} label={label} aria-label={`Thinking effort: ${label}`} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side={placement === "up" ? "top" : "bottom"} align="start" className="w-60">
        <DropdownMenuLabel>Thinking effort</DropdownMenuLabel>
        {efforts.length ? (
          <DropdownMenuRadioGroup value={effort} onValueChange={value => onChange(reasoningEffortForModel(model, value))}>
            {efforts.map(value => (
              <DropdownMenuRadioItem key={value} value={value} className="items-start py-2">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span>{choices[value].label}</span>
                  <span className="text-[11px] font-normal leading-4 text-fg-subtle">{choices[value].detail}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ) : (
          <p className="px-2 py-2 text-xs leading-5 text-fg-subtle">This model manages its own thinking effort.</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
