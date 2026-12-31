"use client";

import * as React from "react";
import { Check, ChevronDown, RefreshCw } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function RouteBar({
  route,
  routes,
  hasGeneratedApp,
  onRouteChange,
  onRefresh,
}: {
  route: string;
  routes: string[];
  hasGeneratedApp: boolean;
  onRouteChange: (route: string) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState(route);
  const [searchDirty, setSearchDirty] = React.useState(false);
  const searchRef = React.useRef<HTMLInputElement>(null);

  const options = routes.length > 0 ? routes : ["/"];
  const normalizedSearch = search.trim().toLowerCase();
  const filtered = searchDirty && normalizedSearch
    ? options.filter((option) => option.toLowerCase().includes(normalizedSearch))
    : options;
  const displayValue = hasGeneratedApp ? (route === "/" ? "Homepage" : route) : "";

  const onOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setSearch(route || "/");
      setSearchDirty(false);
      window.requestAnimationFrame(() => searchRef.current?.select());
    }
  };

  return (
    <div className="flex h-7 w-64 min-w-0 items-center rounded-full border border-line bg-surface-2/70 px-0.5 hover:bg-surface-2 focus-within:ring-2 focus-within:ring-brand/20">
      <Tooltip label="Refresh preview">
        <button
          type="button"
          aria-label="Refresh preview"
          onClick={onRefresh}
          className="grid size-6 flex-none place-items-center rounded-full text-fg-subtle transition-colors duration-150 hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <RefreshCw className="size-4" />
        </button>
      </Tooltip>

      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Select preview route"
            className="flex h-6 min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-1 text-xs font-medium text-fg transition-colors duration-150 hover:bg-surface-3/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <span className={cn("min-w-0 flex-1 truncate text-center", !displayValue && "text-fg-subtle")}>
              {displayValue || <span aria-hidden>&nbsp;</span>}
            </span>
            <ChevronDown className="size-3.5 flex-none text-fg-subtle" />
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="center"
          sideOffset={8}
          className="w-[var(--radix-popover-trigger-width)] min-w-72 p-2"
        >
          <SearchInput
            ref={searchRef}
            value={search}
            onValueChange={(value) => {
              setSearch(value);
              setSearchDirty(true);
            }}
            placeholder="Search routes..."
            aria-label="Search preview routes"
            className="mb-2"
          />

          <div className="max-h-64 overflow-y-auto">
            {filtered.length > 0 ? (
              <div role="listbox" aria-label="Preview routes" className="flex flex-col gap-0.5">
                {filtered.map((option) => {
                  const selected = option === route.split(/[?#]/, 1)[0];
                  return (
                    <button
                      key={option}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onRouteChange(option);
                        setOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left font-mono text-sm transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                        selected
                          ? "bg-surface-3 font-semibold text-fg"
                          : "text-fg-muted hover:bg-surface-3 hover:text-fg",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{option}</span>
                      {selected && <Check className="size-4 flex-none text-brand" />}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="px-3 py-6 text-center text-sm text-fg-subtle">No routes match your search.</p>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
