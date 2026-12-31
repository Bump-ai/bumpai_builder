import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { DocsHeader } from "@/components/docs/docs-header";

export default function DocNotFound() {
  return <article id="docs-content" className="max-w-2xl py-8"><DocsHeader pill="Documentation" title="That guide isn’t here" subtitle="The link may have changed, or the article may no longer be available. Search the docs above or start with the welcome guide." /><Link href="/docs" className="inline-flex items-center gap-2 text-sm font-medium text-brand-text">Back to documentation <ArrowRight size={16} aria-hidden="true" /></Link></article>;
}
