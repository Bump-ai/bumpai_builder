"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/** Markdown used by both Plan review and build details. Wide diagrams stay inside their card. */
export function PlanMarkdown({ content, className }: { content: string; className?: string }) {
  return (
    <div className={cn("min-w-0 max-w-full text-sm leading-7 text-fg-muted", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => <h1 className="mb-6 break-words text-2xl font-semibold leading-tight tracking-tight text-fg">{children}</h1>,
          h2: ({ children }) => <h2 className="mb-3 mt-8 break-words border-b border-line pb-2 text-lg font-semibold leading-snug text-fg first:mt-0">{children}</h2>,
          h3: ({ children }) => <h3 className="mb-2 mt-6 break-words text-base font-semibold leading-snug text-fg">{children}</h3>,
          p: ({ children }) => <p className="mb-4 break-words text-sm leading-7 [overflow-wrap:anywhere]">{children}</p>,
          ul: ({ children }) => <ul className="mb-5 ml-5 list-disc space-y-2 marker:text-brand">{children}</ul>,
          ol: ({ children }) => <ol className="mb-5 ml-5 list-decimal space-y-2 marker:text-brand">{children}</ol>,
          li: ({ children }) => <li className="break-words pl-1 [overflow-wrap:anywhere]">{children}</li>,
          blockquote: ({ children }) => <blockquote className="my-5 border-l-2 border-brand/60 pl-4 text-fg-subtle">{children}</blockquote>,
          pre: ({ children }) => <pre className="my-5 max-w-full overflow-x-auto rounded-xl border border-line bg-surface-1 p-4 font-mono text-xs leading-6 text-fg">{children}</pre>,
          code: ({ className: codeClassName, children }) => {
            const isBlock = Boolean(codeClassName?.startsWith("language-"));
            return (
              <code className={isBlock ? "block min-w-max bg-transparent p-0 font-mono text-xs" : "break-words rounded bg-surface-1 px-1.5 py-0.5 font-mono text-xs text-fg [overflow-wrap:anywhere]"}>
                {children}
              </code>
            );
          },
          table: ({ children }) => <table className="my-5 block max-w-full overflow-x-auto border-collapse text-left text-xs">{children}</table>,
          th: ({ children }) => <th className="whitespace-nowrap border border-line bg-surface-1 px-3 py-2 font-semibold text-fg">{children}</th>,
          td: ({ children }) => <td className="min-w-32 border border-line px-3 py-2 align-top">{children}</td>,
          hr: () => <hr className="my-6 border-line" />,
          a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer" className="break-all text-brand-text underline underline-offset-2">{children}</a>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
