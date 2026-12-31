"use client";

import * as React from "react";
import Link from "next/link";
import type { BlogPost } from "@/types";
import { Tag } from "@/components/ui/tag";
import { EmptyState } from "@/components/ui/empty-state";
import { Newspaper } from "lucide-react";
import { shortDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Blog index with tag filtering + featured posts (docs/pages/website/blog.md). */
export function BlogList({ posts }: { posts: BlogPost[] }) {
  const [tag, setTag] = React.useState("all");

  const allTags = React.useMemo(() => Array.from(new Set(posts.flatMap((p) => p.tags))), [posts]);
  const filtered = tag === "all" ? posts : posts.filter((p) => p.tags.includes(tag));
  const featured = tag === "all" ? filtered.filter((p) => p.featured).slice(0, 2) : [];
  const regular = filtered.filter((p) => !featured.includes(p));

  if (posts.length === 0) {
    return (
      <EmptyState
        icon={<Newspaper />}
        title="No posts yet"
        description="Blog posts will appear here once they're published."
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {allTags.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <FilterChip active={tag === "all"} onClick={() => setTag("all")}>
            All posts
          </FilterChip>
          {allTags.map((t) => (
            <FilterChip key={t} active={tag === t} onClick={() => setTag(t)}>
              {t}
            </FilterChip>
          ))}
        </div>
      )}

      {featured.length > 0 && (
        <div className={cn("grid gap-5", featured.length > 1 ? "md:grid-cols-2" : "max-w-3xl")}>
          {featured.map((post) => (
            <PostCard key={post.id} post={post} featured />
          ))}
        </div>
      )}

      {regular.length > 0 ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {regular.map((post) => (
            <PostCard key={post.id} post={post} />
          ))}
        </div>
      ) : (
        featured.length === 0 && (
          <p className="py-8 text-center text-sm text-fg-subtle">No posts found for the selected tag.</p>
        )
      )}
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        active
          ? "border-line-strong bg-surface-2 text-fg"
          : "border-line text-fg-muted hover:border-line-strong hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

function PostCard({ post, featured }: { post: BlogPost; featured?: boolean }) {
  return (
    <Link
      href={`/blog/${post.slug}`}
      className="group flex flex-col gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
    >
      {post.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {post.tags.slice(0, 2).map((t) => (
            <Tag key={t}>{t}</Tag>
          ))}
        </div>
      )}
      <p className={cn("font-semibold text-fg", featured ? "text-lg" : "text-base")}>{post.title}</p>
      {post.excerpt && <p className="line-clamp-3 text-sm text-fg-muted">{post.excerpt}</p>}
      <div className="mt-auto flex items-center gap-2 pt-1 text-xs text-fg-subtle">
        {post.publishedDate && <span>{shortDate(post.publishedDate)}</span>}
        {post.author && <span>· {post.author}</span>}
        {post.readTime != null && <span>· {post.readTime} min read</span>}
      </div>
    </Link>
  );
}
