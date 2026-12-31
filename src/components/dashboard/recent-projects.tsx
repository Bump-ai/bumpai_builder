"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
import type { Project } from "@/types";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { CreatorAvatarLink } from "@/components/projects/creator-avatar-link";
import { ProjectThumbnail } from "@/components/projects/project-thumbnail";
import { useProfile } from "@/contexts/profile-context";
import { editedLabel } from "@/lib/format";

/**
 * Recent Projects grid (docs: dashboard.md — ProjectGrid, 3-col). Each card's
 * primary visual is the project preview thumbnail (screenshot, else a letter
 * tile of the project name). Below it, the owner's avatar anchors the project
 * name and edit timestamp as one compact metadata row.
 */
export function RecentProjects({ projects, isLoading }: { projects: Project[]; isLoading: boolean }) {
  const { profile } = useProfile();

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card">
            <Skeleton className="aspect-video w-full rounded-none" />
            <div className="flex items-center gap-3 p-4">
              <Skeleton className="size-9 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-24" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-surface-1">
        <EmptyState
          icon={<Sparkles />}
          title="No projects yet"
          description="Your recent projects will appear here once you start building with Bump AI."
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {projects.map((project) => {
        // Owner = the project's creator, else the current user (their own project).
        const ownerName = project.creator?.name ?? profile?.name ?? null;
        const ownerAvatar = project.creator?.avatar ?? profile?.avatar ?? null;
        const ownerUsername = project.creator?.username ?? profile?.username ?? null;
        const projectHref = `/projects/${project.id}/builder`;

        return (
          <div
            key={project.id}
            className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover"
          >
            {/* Project preview — the project's own screenshot / letter tile */}
            <Link
              href={projectHref}
              aria-label={`Open ${project.name}`}
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
            >
              <ProjectThumbnail project={project} className="aspect-video w-full border-b border-line" />
            </Link>

            <div className="flex items-center gap-3 p-4">
              <CreatorAvatarLink name={ownerName} avatar={ownerAvatar} username={ownerUsername} />
              <Link
                href={projectHref}
                className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <div className="truncate text-sm font-medium text-fg">{project.name}</div>
                <div className="truncate text-xs text-fg-subtle">
                  {project.updatedAt ? editedLabel(project.updatedAt) : "Not edited yet"}
                </div>
              </Link>
            </div>
          </div>
        );
      })}
    </div>
  );
}
