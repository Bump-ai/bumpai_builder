"use client";

import * as React from "react";
import { Check, ChevronDown, User, X } from "lucide-react";
import type { ProjectCreator } from "@/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

/** Creator filter — searchable dropdown that collapses to a chip (docs: CreatorSelector). */
export function CreatorSelector({
  creators,
  value,
  onChange,
  onClear,
}: {
  creators: ProjectCreator[];
  value: string | null;
  onChange: (id: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const selected = creators.find((c) => c.id === value) ?? null;
  const filtered = creators.filter((c) => c.name.toLowerCase().includes(query.toLowerCase())).slice(0, 10);

  if (selected) {
    return (
      <span className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface-2 pl-2 pr-1 text-sm">
        <Avatar name={selected.name} src={selected.avatar} size="xs" />
        <span className="max-w-32 truncate font-medium text-fg">{selected.name}</span>
        <button
          type="button"
          aria-label="Clear creator filter"
          onClick={onClear}
          className="grid size-6 place-items-center rounded text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      </span>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface-2 px-3 text-sm font-medium text-fg transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
        >
          <User className="size-4 text-fg-subtle" />
          <span className="hidden sm:inline">Creator</span>
          <ChevronDown className="size-4 text-fg-subtle" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2">
        <SearchInput value={query} onValueChange={setQuery} placeholder="Search creators…" className="mb-2" />
        <div className="max-h-64 overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-fg-subtle">No creators found.</p>
          ) : (
            filtered.map((creator) => (
              <button
                key={creator.id}
                type="button"
                onClick={() => {
                  onChange(creator.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors hover:bg-surface-3",
                  creator.id === value ? "text-fg" : "text-fg-muted",
                )}
              >
                <Avatar name={creator.name} src={creator.avatar} size="xs" />
                <span className="flex-1 truncate">{creator.name}</span>
                {creator.id === value && <Check className="size-4 text-brand" />}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
