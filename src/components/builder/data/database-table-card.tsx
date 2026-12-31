import { Table2 } from "lucide-react";

export function DatabaseTableCard({ name, detail, onOpen }: {
  name: string;
  detail: string;
  onOpen: () => void;
}) {
  return <button type="button" onClick={onOpen}
    className="flex min-w-0 items-center gap-3 rounded-xl border border-line bg-surface-2 p-2.5 text-left hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-brand">
    <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-surface-3 text-fg-muted">
      <Table2 className="size-4" aria-hidden />
    </span>
    <span className="min-w-0">
      <span className="block break-words text-sm font-semibold">{name}</span>
      <span className="block text-xs text-fg-muted">{detail}</span>
    </span>
  </button>;
}
