import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { listBlogPosts } from "@/lib/api/content";
import { BlogList } from "@/components/site/blog-list";

export const metadata: Metadata = { alternates: publicCanonical("/blog"), title: "Blog" };

export default async function BlogPage() {
  const posts = await listBlogPosts();

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 sm:py-20">
      <header className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">Blog</h1>
        <p className="max-w-2xl text-base leading-relaxed text-fg-muted">
          Product notes, practical ideas, and an honest look at where Bump AI is going next.
        </p>
      </header>
      <div className="mt-12">
        <BlogList posts={posts} />
      </div>
    </div>
  );
}
