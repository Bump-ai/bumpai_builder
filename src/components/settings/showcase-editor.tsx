"use client";

import * as React from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, ImageOff, Plus, Trash2 } from "lucide-react";
import { AuthenticatedImage } from "@/components/ui/authenticated-image";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tag } from "@/components/ui/tag";
import { toast } from "@/lib/toast";
import type { ShowcaseCandidateProject, ShowcaseProjectReference } from "@/types";

interface ShowcaseEditorProps {
  initialSelection?: ShowcaseProjectReference[];
  disabled?: boolean;
  loadProjects: () => Promise<ShowcaseCandidateProject[]>;
  onSave: (selection: ShowcaseProjectReference[]) => Promise<void>;
}

function isEligible(project: ShowcaseCandidateProject) {
  return project.isPublished && project.publishVisibility === "public";
}

function projectStatus(project: ShowcaseCandidateProject) {
  if (!project.isPublished) return { label: "Not deployed", variant: "outline" as const };
  if (project.publishVisibility !== "public") return { label: "Private", variant: "danger" as const };
  return { label: "Public", variant: "brand" as const };
}

function ProjectThumbnail({ project }: { project: ShowcaseCandidateProject }) {
  if (!project.screenshotUrl) {
    return (
      <div className="grid aspect-video w-full place-items-center bg-surface-2 text-fg-subtle">
        <ImageOff className="size-6" />
      </div>
    );
  }
  return (
    <AuthenticatedImage
      src={project.screenshotUrl}
      alt=""
      className="aspect-video w-full bg-surface-2 object-cover"
    />
  );
}

function SortableProjectCard({
  project,
  disabled,
  onRemove,
}: {
  project: ShowcaseCandidateProject;
  disabled?: boolean;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: project.id,
    disabled,
  });
  return (
    <article
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card ${isDragging ? "z-10 opacity-70" : ""}`}
    >
      <ProjectThumbnail project={project} />
      <div className="flex items-center gap-2 p-3">
        <button
          type="button"
          className="cursor-grab touch-none rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg active:cursor-grabbing disabled:cursor-not-allowed"
          aria-label={`Drag ${project.name}`}
          disabled={disabled}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
        <p className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{project.name}</p>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={`Remove ${project.name} from showcase`}
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
    </article>
  );
}

export function ShowcaseEditor({
  initialSelection,
  disabled = false,
  loadProjects,
  onSave,
}: ShowcaseEditorProps) {
  const [projects, setProjects] = React.useState<ShowcaseCandidateProject[]>([]);
  const [selection, setSelection] = React.useState<string[]>([]);
  const [dialogSelection, setDialogSelection] = React.useState<string[]>([]);
  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const nextProjects = await loadProjects();
      setProjects(nextProjects);
      const eligibleIds = new Set(nextProjects.filter(isEligible).map((project) => project.id));
      const ordered = [...(initialSelection ?? [])]
        .sort((a, b) => a.order - b.order)
        .map((item) => item.projectId)
        .filter((id) => eligibleIds.has(id));
      setSelection(ordered);
    } catch {
      toast({ title: "Couldn't load showcase projects", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [initialSelection, loadProjects]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const byId = React.useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const selectedProjects = selection.flatMap((id) => byId.get(id) ?? []);

  const persist = async (nextIds: string[]) => {
    setSaving(true);
    try {
      const normalized = nextIds.map((projectId, order) => ({ projectId, order }));
      await onSave(normalized);
      setSelection(nextIds);
      toast({ title: "Showcase updated", variant: "success" });
      return true;
    } catch {
      toast({ title: "Couldn't update showcase", variant: "destructive" });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = selection.indexOf(String(active.id));
    const to = selection.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const previous = selection;
    const next = arrayMove(selection, from, to);
    setSelection(next);
    if (!(await persist(next))) setSelection(previous);
  };

  const remove = async (projectId: string) => {
    const previous = selection;
    const next = selection.filter((id) => id !== projectId);
    setSelection(next);
    if (!(await persist(next))) setSelection(previous);
  };

  const showPicker = () => {
    setDialogSelection(selection);
    setOpen(true);
  };

  const savePicker = async () => {
    const ordered = [
      ...selection.filter((id) => dialogSelection.includes(id)),
      ...dialogSelection.filter((id) => !selection.includes(id)),
    ];
    if (await persist(ordered)) setOpen(false);
  };

  return (
    <>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-fg">Featured projects</p>
            <p className="text-sm text-fg-muted">Only deployed public projects can appear on your profile.</p>
          </div>
          <Button type="button" variant="secondary" onClick={showPicker} disabled={disabled || loading}>
            <Plus />
            Add projects
          </Button>
        </div>

        {loading ? (
          <div className="h-32 animate-pulse rounded-lg border border-line bg-surface-2" />
        ) : selectedProjects.length ? (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={selection} strategy={rectSortingStrategy}>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {selectedProjects.map((project) => (
                  <SortableProjectCard
                    key={project.id}
                    project={project}
                    disabled={disabled || saving}
                    onRemove={() => remove(project.id)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        ) : (
          <div className="rounded-lg border border-dashed border-line-strong px-5 py-8 text-center">
            <p className="text-sm font-medium text-fg">No featured projects yet</p>
            <p className="mt-1 text-sm text-fg-muted">Deploy a project publicly, then add it here.</p>
          </div>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto]">
          <DialogHeader>
            <DialogTitle>Choose featured projects</DialogTitle>
            <DialogDescription>
              You can see every project and its status, but only deployed public projects are selectable.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-2 overflow-y-auto pr-1">
            {projects.length ? projects.map((project) => {
              const eligible = isEligible(project);
              const status = projectStatus(project);
              const checked = dialogSelection.includes(project.id);
              return (
                <label
                  key={project.id}
                  className={`flex items-center gap-3 rounded-lg border border-line p-3 ${eligible ? "cursor-pointer hover:bg-surface-2" : "cursor-not-allowed opacity-65"}`}
                >
                  <Checkbox
                    checked={checked}
                    disabled={!eligible}
                    onCheckedChange={(value) => {
                      if (!eligible) return;
                      setDialogSelection((current) =>
                        value
                          ? [...current, project.id]
                          : current.filter((id) => id !== project.id),
                      );
                    }}
                  />
                  <div className="size-16 shrink-0 overflow-hidden rounded-md border border-line">
                    <ProjectThumbnail project={project} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">{project.name}</p>
                    <p className="text-xs text-fg-subtle">
                      {eligible ? "Ready to feature" : project.isPublished ? "Change publishing visibility to public first" : "Deploy this project first"}
                    </p>
                  </div>
                  <Tag variant={status.variant}>{status.label}</Tag>
                </label>
              );
            }) : (
              <p className="py-10 text-center text-sm text-fg-muted">No projects found.</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" onClick={savePicker} loading={saving}>Save selection</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
