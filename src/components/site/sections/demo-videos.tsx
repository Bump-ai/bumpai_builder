import { Play } from "lucide-react";
import type { DemoVideo } from "@/types";
import { SiteSection, SectionHeading } from "@/components/site/site-section";

/**
 * Demo videos (docs: DemoVideos). Content-driven — renders only when the
 * content backend provides videos, so nothing is fabricated locally.
 */
export function DemoVideos({
  title,
  subtitle,
  items,
}: {
  title: string;
  subtitle?: string;
  items: DemoVideo[];
}) {
  if (items.length === 0) return null;
  return (
    <SiteSection>
      {title && <SectionHeading title={title} subtitle={subtitle} />}
      <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((video) => (
          <a
            key={video.id}
            href={`https://www.youtube.com/watch?v=${video.videoId}`}
            target="_blank"
            rel="noreferrer"
            className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            <span className="relative block aspect-video overflow-hidden bg-surface-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://img.youtube.com/vi/${video.videoId}/maxresdefault.jpg`}
                alt=""
                className="size-full object-cover"
              />
              <span className="absolute inset-0 grid place-items-center">
                <span className="grid size-12 place-items-center rounded-full bg-canvas/70 text-fg backdrop-blur-sm">
                  <Play className="size-5" />
                </span>
              </span>
            </span>
            <span className="p-4 text-sm font-medium text-fg">{video.title}</span>
          </a>
        ))}
      </div>
    </SiteSection>
  );
}
