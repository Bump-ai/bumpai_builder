"use client";

import * as React from "react";
import Link from "next/link";
import { Clock, Play, Video } from "lucide-react";
import type { VideoTutorial } from "@/types";
import { listVideoTutorials } from "@/lib/api/docs";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { FilterChips } from "@/components/common/filter-chips";
import { DocsHeader } from "./docs-header";

const CATEGORIES = [
  "All Videos",
  "Getting Started",
  "Features",
  "Integrations",
  "Deployment",
  "Best Practices",
  "Troubleshooting",
] as const;

/** Video tutorials (docs/pages/web-app/docs-video-tutorials.md). */
export function DocsVideosView() {
  const [videos, setVideos] = React.useState<VideoTutorial[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [category, setCategory] = React.useState<(typeof CATEGORIES)[number]>("All Videos");

  const load = React.useCallback(() => {
    setLoading(true);
    setError(false);
    return listVideoTutorials()
      .then(setVideos)
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const filtered = videos.filter((v) => {
    const inCat = category === "All Videos" || v.category === category;
    const q = search.trim().toLowerCase();
    const inSearch = !q || v.title.toLowerCase().includes(q);
    return inCat && inSearch;
  });

  const categoryCount = new Set(videos.map((v) => v.category)).size;

  const clear = () => {
    setSearch("");
    setCategory("All Videos");
  };

  return (
    <div className="flex flex-col gap-8">
      <DocsHeader pill="Video Learning" title="Video Tutorials" subtitle="Watch step-by-step guides for building with Bump AI." />

      {videos.length > 0 && <div className="flex flex-col gap-4">
        <SearchInput value={search} onValueChange={setSearch} placeholder="Search videos…" className="max-w-md" aria-label="Search videos" />
        <FilterChips options={CATEGORIES} value={category} onChange={setCategory} ariaLabel="Filter videos by category" />
      </div>}

      {/* Stats: factual derived counts only */}
      {videos.length > 0 && <div className="grid grid-cols-2 gap-3 sm:max-w-sm">
        <Stat label="Videos" value={videos.length} />
        <Stat label="Categories" value={categoryCount} />
      </div>}

      {loading ? (
        <div className="grid place-items-center py-16">
          <Spinner />
        </div>
      ) : error ? (
        <EmptyState
          icon={<Video />}
          title="Couldn’t load videos"
          description="Something went wrong while loading the tutorials."
          action={
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Video />}
          title="No videos found"
          description={
            search.trim() || category !== "All Videos"
              ? "No videos match your filters."
              : "No video tutorials are available yet. Our written quick-start guide will help you build your first app."
          }
          action={
            (search.trim() || category !== "All Videos") ? (
              <Button variant="secondary" onClick={clear}>
                Clear Filters
              </Button>
            ) : <Button asChild variant="secondary"><Link href="/docs/quick-start">Read the quick-start guide</Link></Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          <Accordion type="single" collapsible className="w-full">
            {filtered.map((v) => (
              <AccordionItem key={v.id} value={v.id}>
                <AccordionTrigger>
                  <span className="flex flex-1 items-center gap-3">
                    <Play className="size-4 shrink-0 text-brand-text" />
                    <span className="flex-1">{v.title}</span>
                    <Tag>{v.category}</Tag>
                    <span className="flex items-center gap-1 text-xs text-fg-subtle">
                      <Clock className="size-3.5" />
                      {v.duration}
                    </span>
                  </span>
                </AccordionTrigger>
                <AccordionContent>
                  <div className="aspect-video w-full overflow-hidden rounded-md border border-line bg-surface-2">
                    <iframe
                      src={v.videoUrl}
                      title={v.title}
                      className="size-full"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>
                  {v.description && <p className="mt-3 text-sm text-fg-muted">{v.description}</p>}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
          <p className="text-xs text-fg-subtle">
            Showing <span className="tabular-nums">{filtered.length}</span> of{" "}
            <span className="tabular-nums">{videos.length}</span> videos
          </p>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-line bg-surface-1 p-4 shadow-card">
      <span className="text-xl font-semibold tabular-nums text-fg">{value}</span>
      <span className="text-xs text-fg-subtle">{label}</span>
    </div>
  );
}
