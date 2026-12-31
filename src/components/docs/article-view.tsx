import Link from "next/link";
import { ArrowLeft, FileQuestion } from "lucide-react";
import DOMPurify from "isomorphic-dompurify";
import type { DocArticle } from "@/types";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { EmptyState } from "@/components/ui/empty-state";
import { LogoMark } from "@/components/brand/logo";

/** Article view (docs/pages/web-app/docs-article.md). Body HTML is sanitized. */
export function ArticleView({ article }: { article: DocArticle | null }) {
  if (!article) {
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        <EmptyState
          icon={<FileQuestion />}
          title="Article Not Found"
          description="This article doesn’t exist or isn’t available yet. Explore the documentation to find a related guide."
          action={
            <Button asChild variant="secondary">
              <Link href="/docs">Back to documentation</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const clean = DOMPurify.sanitize(article.content);

  return (
    <article className="mx-auto flex max-w-3xl flex-col gap-6">
      <BackLink />
      <header className="flex flex-col gap-3">
        <Tag>{article.category}</Tag>
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{article.title}</h1>
      </header>
      <div
        className="flex flex-col gap-4 rounded-lg border border-line bg-surface-1 p-6 text-sm leading-relaxed text-fg-muted shadow-card [&_a]:text-brand-text [&_a]:underline [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-fg [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-fg [&_li]:ml-4 [&_li]:list-disc [&_strong]:font-semibold [&_strong]:text-fg"
        // Sanitized above with DOMPurify (docs security requirement).
        dangerouslySetInnerHTML={{ __html: clean }}
      />
      <div className="flex items-center justify-center gap-1.5 pt-2 text-xs text-fg-subtle">
        Built with
        <LogoMark size="sm" className="size-5 text-xs" />
        Bump AI
      </div>
    </article>
  );
}

function BackLink() {
  return (
    <Button asChild variant="ghost" size="sm" className="-ml-2 self-start text-fg-muted">
      <Link href="/docs">
        <ArrowLeft />
        Back to documentation
      </Link>
    </Button>
  );
}
