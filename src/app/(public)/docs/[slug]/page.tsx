import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDocArticle } from "@/lib/api/docs";
import { ProductDocPage } from "@/components/docs/product-doc-page";
import { docHref, findProductDoc } from "@/content/help";

type Props = { params: Promise<{ slug: string }> };

// Preserve links to the separately distributed guides without shadowing CMS articles.
const guideRoutes = new Set([
  "quick-start",
  "dashboard",
  "what-can-you-build",
  "builder",
  "prompting",
  "data-and-integrations",
  "connectors",
  "connect-shopify",
  "publishing",
  "custom-domains",
  "individuals-and-teams",
  "collaboration",
  "pricing",
  "credits-and-byok",
]);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const doc = findProductDoc(slug);
  return doc
    ? {
        title: `${doc.title} · Documentation`,
        description: doc.description,
        alternates: publicCanonical(docHref(doc.slug)),
      }
    : { title: "Documentation" };
}

export default async function DocArticlePage({ params }: Props) {
  const { slug } = await params;
  if (slug === "welcome" || guideRoutes.has(slug)) redirect("/docs");
  const doc = findProductDoc(slug);
  if (doc) return <ProductDocPage doc={doc} />;
  // Preserve existing CMS article URLs alongside the product guides.
  const article = await getDocArticle(slug);
  if (!article) notFound();
  const { ArticleView } = await import("@/components/docs/article-view");
  return <div id="docs-content"><ArticleView article={article} /></div>;
}
