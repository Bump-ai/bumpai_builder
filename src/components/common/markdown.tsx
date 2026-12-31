import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/**
 * Shared Markdown renderer (docs: blog-post.md / legal / about "Markdown
 * component", chat.md react-markdown + remark-gfm). Theme-safe prose styling
 * via semantic tokens — no @tailwindcss/typography, no hardcoded colors.
 */
export function Markdown({ content, className }: { content: string; className?: string }) {
  return (
    <div
      className={cn(
        "flex flex-col gap-4 text-sm leading-relaxed text-fg-muted",
        "[&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:text-fg [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-fg [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-fg",
        "[&_a]:text-brand-text [&_a]:underline [&_a]:underline-offset-2 [&_strong]:font-semibold [&_strong]:text-fg [&_em]:italic",
        "[&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1.5 [&_ul]:pl-5 [&_li]:list-disc [&_ol]:flex [&_ol]:flex-col [&_ol]:gap-1.5 [&_ol]:pl-5 [&_ol_li]:list-decimal",
        "[&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_code]:text-fg",
        "[&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-line [&_pre]:bg-surface-2 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_blockquote]:border-l-2 [&_blockquote]:border-line-strong [&_blockquote]:pl-4 [&_blockquote]:text-fg-subtle",
        "[&_img]:rounded-lg [&_img]:border [&_img]:border-line [&_hr]:border-line",
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}
