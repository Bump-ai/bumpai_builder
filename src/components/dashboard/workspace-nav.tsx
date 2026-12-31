"use client";

import { SearchInput } from "@/components/ui/search-input";

/** Compact project search for the dashboard workspace. */
export function WorkspaceNav({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (v: string) => void;
}) {
  return (
    <div className="rounded-lg border border-line bg-surface-1 p-1.5 pl-0 focus-within:border-line-strong">
      <SearchInput
        value={query}
        onValueChange={onQueryChange}
        placeholder="Search projects…"
        aria-label="Search projects"
        className="min-w-0 flex-1"
        // The bar owns the chrome now — the field must not draw its own.
        inputClassName="h-9 rounded-md border-0 bg-transparent focus-visible:border-0 focus-visible:ring-0 focus-visible:ring-offset-0"
      />
    </div>
  );
}
