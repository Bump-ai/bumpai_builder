"use client";

import * as React from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange"> {
  value: string;
  onValueChange: (v: string) => void;
  onClear?: () => void;
  /**
   * Override the field's own chrome. Needed when the input is EMBEDDED in a
   * larger bar that already supplies the border and fill — otherwise you get a
   * box inside a box. Merged last (twMerge), so omitting it leaves every existing
   * call site byte-identical.
   */
  inputClassName?: string;
}

export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  ({ className, inputClassName, value, onValueChange, onClear, placeholder = "Search…", ...props }, ref) => (
    <div className={cn("relative flex items-center", className)}>
      <Search className="pointer-events-none absolute left-3 size-4 text-fg-subtle" aria-hidden />
      <input
        ref={ref}
        type="search"
        role="searchbox"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            onValueChange("");
            onClear?.();
          }
        }}
        placeholder={placeholder}
        className={cn(
          "h-9 w-full rounded-md border border-line-strong bg-field pl-9 pr-9 text-sm text-fg",
          "placeholder:text-fg-subtle [&::-webkit-search-cancel-button]:appearance-none",
          "transition-[border-color,box-shadow] duration-150 ease-out",
          "focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
          inputClassName,
        )}
        {...props}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onValueChange("");
            onClear?.();
          }}
          className="absolute right-2 grid size-6 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  ),
);
SearchInput.displayName = "SearchInput";
