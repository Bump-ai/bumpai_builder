import { FolderOpen } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";

export function BuilderFiles() {
  return (
    <section aria-labelledby="builder-files-title" className="flex size-full min-h-0 flex-col overflow-auto rounded-xl border border-line bg-surface-1">
      <div className="border-b border-line p-4">
        <h2 id="builder-files-title" className="text-base font-semibold">Files</h2>
      </div>
      <EmptyState className="flex-1" icon={<FolderOpen aria-hidden />} title="Coming soon" />
    </section>
  );
}
