import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Composable table primitives (design_system tables). Hairline borders, quiet
 * header row, subtle row hover — the single table style across the app
 * (settings/members, admin directories, blog list, platform panels).
 */
function Table({ className, minWidth, ...props }: React.TableHTMLAttributes<HTMLTableElement> & { minWidth?: number }) {
  return (
    <div className="overflow-x-auto">
      <table
        className={cn("w-full border-collapse text-sm", className)}
        style={minWidth ? { minWidth } : undefined}
        {...props}
      />
    </div>
  );
}

function TableHead({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn(className)} {...props} />;
}

function TableBody({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn(className)} {...props} />;
}

function TableHeaderRow({ className, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={cn("border-b border-line text-left text-xs font-medium text-fg-subtle", className)} {...props} />;
}

function TableRow({ className, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      className={cn("border-b border-line transition-colors last:border-0 hover:bg-surface-2", className)}
      {...props}
    />
  );
}

function TableHeaderCell({ className, ...props }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return <th className={cn("px-4 py-3 font-medium", className)} {...props} />;
}

function TableCell({ className, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn("px-4 py-3 align-middle text-fg", className)} {...props} />;
}

/** Full-width message row for loading / empty / error states inside a table. */
function TableMessage({ colSpan, children }: { colSpan: number; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-12 text-center text-sm text-fg-subtle">
        {children}
      </td>
    </tr>
  );
}

export { Table, TableHead, TableBody, TableHeaderRow, TableRow, TableHeaderCell, TableCell, TableMessage };
