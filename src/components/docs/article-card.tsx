import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";
import type { DocArticle } from "@/types";
import { Tag } from "@/components/ui/tag";

/** Guidelines article card (docs: ArticleCard). */
export function ArticleCard({ article }: { article: DocArticle }) {
  return (
    <Link
      href={`/docs/${article.slug}`}
      className="group flex flex-col gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
    >
      <span className="grid size-9 place-items-center rounded-md border border-line bg-surface-2 text-fg-muted">
        <BookOpen className="size-4" />
      </span>
      <div className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold text-fg">{article.title}</h3>
        <p className="line-clamp-2 text-sm leading-relaxed text-fg-muted">{article.excerpt}</p>
      </div>
      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
        <Tag>{article.category}</Tag>
        <span className="flex items-center gap-1 text-xs font-medium text-brand-text">
          Read More
          <ArrowRight className="size-3.5 transition-transform duration-150 ease-out group-hover:translate-x-0.5" />
        </span>
      </div>
    </Link>
  );
}
