import type { LegalContent } from "@/types";
import { Markdown } from "@/components/common/markdown";

/** Renders a legal document (Privacy / Terms) or a documented empty placeholder. */
export function LegalPage({ content, emptyText }: { content: LegalContent; emptyText: string }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6 sm:py-20">
      <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">{content.title}</h1>
      <div className="mt-8">
        {content.body ? (
          <Markdown content={content.body} />
        ) : (
          <p className="text-sm italic text-fg-subtle">{emptyText}</p>
        )}
      </div>
    </div>
  );
}
