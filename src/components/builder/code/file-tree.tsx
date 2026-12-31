"use client";

import * as React from "react";
import { ChevronRight, Download, File as FileIcon, FolderClosed, FolderOpen, LoaderCircle } from "lucide-react";
import type { FileNode } from "@/types";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { isApiEnabled } from "@/lib/api/client";
import { downloadProjectCode } from "@/lib/api/builder";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/** Searchable file tree + Export Project Code (docs: builder Sidebar). */
export function FileTree({
  projectId,
  fileTree,
  selectedPath,
  onSelect,
}: {
  projectId: string;
  fileTree: FileNode[];
  selectedPath: string | null;
  onSelect: (node: FileNode) => void;
}) {
  const [search, setSearch] = React.useState("");
  const [isExporting, setIsExporting] = React.useState(false);

  const filtered = React.useMemo(() => filterTree(fileTree, search.trim().toLowerCase()), [fileTree, search]);

  const onExport = async () => {
    if (!isApiEnabled()) {
      toast({ title: "Export isn't available yet", description: "Connect the Bump AI backend to export project code." });
      return;
    }
    if (isExporting) return;

    setIsExporting(true);
    try {
      const { blob, filename } = await downloadProjectCode(projectId);
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = filename;
      link.rel = "noopener noreferrer";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
      toast({ title: "Project export started", variant: "success" });
    } catch (error) {
      toast({
        title: "Couldn't export project code",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="flex h-full w-64 flex-none flex-col border-r border-line bg-surface-1 xl:w-72">
      <div className="border-b border-line p-3">
        <SearchInput value={search} onValueChange={setSearch} placeholder="Search files…" />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {fileTree.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs text-fg-subtle">
            Files will appear here as the agent builds your app.
          </p>
        ) : filtered.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs text-fg-subtle">No files match your search.</p>
        ) : (
          <ul className="flex flex-col">
            {filtered.map((node) => (
              <TreeItem key={node.path} node={node} depth={0} selectedPath={selectedPath} onSelect={onSelect} />
            ))}
          </ul>
        )}
      </div>

      <div className="border-t border-line p-3">
        <Button variant="secondary" size="sm" className="w-full" onClick={onExport} disabled={isExporting}>
          {isExporting ? <LoaderCircle className="animate-spin" /> : <Download />}
          {isExporting ? "Preparing export…" : "Export Project Code"}
        </Button>
      </div>
    </div>
  );
}

function TreeItem({
  node,
  depth,
  selectedPath,
  onSelect,
}: {
  node: FileNode;
  depth: number;
  selectedPath: string | null;
  onSelect: (node: FileNode) => void;
}) {
  const [open, setOpen] = React.useState(depth < 1);
  const pad = { paddingLeft: `${depth * 12 + 8}px` };

  if (node.type === "folder") {
    return (
      <li>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          style={pad}
          className="flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <ChevronRight className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform", open && "rotate-90")} />
          {open ? <FolderOpen className="size-4 shrink-0 text-fg-subtle" /> : <FolderClosed className="size-4 shrink-0 text-fg-subtle" />}
          <span className="truncate font-mono text-xs">{node.name}</span>
        </button>
        {open && node.children && (
          <ul className="flex flex-col">
            {node.children.map((child) => (
              <TreeItem key={child.path} node={child} depth={depth + 1} selectedPath={selectedPath} onSelect={onSelect} />
            ))}
          </ul>
        )}
      </li>
    );
  }

  const active = selectedPath === node.path;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(node)}
        style={pad}
        className={cn(
          "flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
          active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
        )}
      >
        <span className="w-3.5 shrink-0" />
        <FileIcon className="size-4 shrink-0 text-fg-subtle" />
        <span className="truncate font-mono text-xs">{node.name}</span>
      </button>
    </li>
  );
}

function filterTree(nodes: FileNode[], query: string): FileNode[] {
  if (!query) return nodes;
  const out: FileNode[] = [];
  for (const node of nodes) {
    if (node.type === "folder") {
      const children = filterTree(node.children ?? [], query);
      if (children.length > 0 || node.name.toLowerCase().includes(query)) {
        out.push({ ...node, children });
      }
    } else if (node.name.toLowerCase().includes(query)) {
      out.push(node);
    }
  }
  return out;
}
