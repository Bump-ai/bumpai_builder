"use client";

import Link from "next/link";
import { ChevronRight, Ellipsis, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export function ProjectsHeader({
  folder,
  onOpenRoot,
  onNewFolder,
  onEditFolder,
  onDeleteFolder,
}: {
  folder?: string;
  onOpenRoot: () => void;
  onNewFolder: () => void;
  onEditFolder: () => void;
  onDeleteFolder: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        {folder && <>
          <button type="button" onClick={onOpenRoot} className="text-sm text-fg-muted hover:text-fg hover:underline">Projects</button>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
        </>}
        <h1 className="truncate text-xl font-semibold tracking-tight text-fg">{folder ?? "Projects"}</h1>
        {folder && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Folder options"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={onEditFolder}><Pencil /> Edit folder</DropdownMenuItem>
            <DropdownMenuItem destructive onSelect={onDeleteFolder}><Trash2 /> Delete folder</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="secondary" size="sm" className="rounded-full" onClick={onNewFolder}>New folder</Button>
        <Button asChild size="sm" className="rounded-full"><Link href="/dashboard?new=1#new">New project</Link></Button>
      </div>
    </div>
  );
}
