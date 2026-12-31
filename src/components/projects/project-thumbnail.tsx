"use client";

import * as React from "react";
import type { Project } from "@/types";
import { resolveAuthenticatedImageUrl } from "@/lib/api/authenticated-resource";
import { cn } from "@/lib/utils";

function ProtectedProjectScreenshot({
  url,
  fallback,
}: {
  url: string;
  fallback: React.ReactNode;
}) {
  const [source, setSource] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;

    setSource(null);
    void resolveAuthenticatedImageUrl(url)
      .then((resolvedUrl) => {
        if (!cancelled) setSource(resolvedUrl);
      })
      .catch(() => {
        if (!cancelled) setSource(null);
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  if (!source) return fallback;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={source}
      alt=""
      draggable={false}
      onError={() => setSource(null)}
      className="pointer-events-none size-full select-none object-cover"
    />
  );
}

/**
 * Project preview thumbnail (docs: ProjectCard "screenshot/letter thumbnail").
 * Shows the project's own screenshot when available; otherwise a neutral
 * project-preview placeholder carrying the project monogram. The placeholder is
 * a SQUARE project tile — deliberately not the circular, multi-hue gradient used
 * for user avatars — so the thumbnail always reads as the project itself and is
 * never mistaken for the owner's avatar (client direction; §5.2).
 */
export function ProjectThumbnail({ project, className }: { project: Project; className?: string }) {
  const fallback = (
    <div className="grid size-full place-items-center" aria-hidden>
      <span className="grid size-9 place-items-center rounded-md border border-line bg-surface-3 text-sm font-semibold text-fg-muted">
        {project.name.charAt(0).toUpperCase()}
      </span>
    </div>
  );
  return (
    <div className={cn("grid place-items-center overflow-hidden bg-surface-2", className)}>
      {project.screenshotUrl ? <ProtectedProjectScreenshot url={project.screenshotUrl} fallback={fallback} /> : fallback}
    </div>
  );
}
