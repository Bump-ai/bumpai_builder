import type { MetadataRoute } from "next";
import { BLOG_POSTS } from "@/content/blog";
import { PRODUCT_DOCS, docHref } from "@/content/help";
import { publicCanonical } from "@/lib/content/public-seo";

// The same image can run in multiple environments. Check the release environment at request time.
export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  if (process.env.BUMPAI_ENVIRONMENT !== "prod") return [];

  const paths = [
    "/",
    "/about",
    "/affiliates",
    "/blog",
    "/contact",
    "/pricing",
    "/terms",
    "/docs/videos",
    ...PRODUCT_DOCS.map(({ slug }) => docHref(slug)),
    ...BLOG_POSTS.map(({ slug }) => `/blog/${encodeURIComponent(slug)}`),
  ];

  return paths.map(path => ({ url: publicCanonical(path).canonical }));
}
