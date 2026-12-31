import { Pencil, X } from "lucide-react";
import { SelectElementIcon } from "../preview/select-element-icon";
import type { PreviewChipContext } from "@/lib/builder/preview-interactions";
import { cn } from "@/lib/utils";

const chipClass = "inline-flex items-center gap-1 rounded-md border border-line bg-surface-1 px-1.5 py-0.5 text-xs text-fg";
const removeClass = "rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg";

export function PreviewContextChips({ context, onRemove, className }: {
  context: PreviewChipContext;
  onRemove?: (selector?: string) => void;
  className?: string;
}) {
  const { elements, drawing, commentThread, textEdits } = context;
  if (!elements.length && !drawing?.count && !commentThread) return null;

  return (
    <div role="list" aria-label="Preview context" className={cn("flex flex-wrap gap-1.5", className)}>
      {elements.map(element => (
        <span role="listitem" key={element.selector} className={chipClass}
          title={textEdits?.find(edit => edit.element.selector === element.selector)?.after || element.text || (onRemove ? element.selector : undefined)}>
          <SelectElementIcon className="size-3.5" />
          {element.tag}
          {onRemove && (
            <button type="button" aria-label={"Remove selected " + element.tag} className={removeClass}
              onClick={() => onRemove(element.selector)}><X className="size-3" /></button>
          )}
        </span>
      ))}
      {Boolean(drawing?.count) && (
        <span role="listitem" className={chipClass}>
          <Pencil aria-hidden className="size-3.5" />
          {drawing?.pending ? "Preparing annotation…" : "Annotation"}
          {onRemove && (
            <button type="button" aria-label="Remove Annotation from context" className={removeClass}
              onClick={() => onRemove()}><X className="size-3" /></button>
          )}
        </span>
      )}
      {commentThread && (
        <span role="listitem" title={commentThread.text} className={chipClass}>
          Comment thread
          {onRemove && (
            <button type="button" aria-label="Remove comment thread from context" className={removeClass}
              onClick={() => onRemove()}><X className="size-3" /></button>
          )}
        </span>
      )}
    </div>
  );
}
