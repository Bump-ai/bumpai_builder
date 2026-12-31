import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { BlogPost } from "@/types";
import { getBlogPost, listBlogPosts } from "@/lib/api/content";
import { Tag } from "@/components/ui/tag";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/common/markdown";
import { IntegrationRoadmapDiagram } from "@/components/site/integration-roadmap-diagram";
import { shortDate } from "@/lib/format";

type BlogPostPageProps = { params: Promise<{ slug: string }> };

const INTEGRATION_ROADMAP_MARKER = "<!-- integration-roadmap -->";

export async function generateStaticParams() {
  const posts = await listBlogPosts();
  return posts.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: BlogPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = await getBlogPost(slug);

  return post
    ? {
        title: post.title,
        description: post.excerpt,
        alternates: publicCanonical(`/blog/${encodeURIComponent(post.slug)}`),
      }
    : { title: "Post not found · Blog", description: "The requested Bump AI blog post could not be found." };
}

export default async function BlogPostPage({ params }: BlogPostPageProps) {
  const { slug } = await params;
  const post = await getBlogPost(slug);

  if (!post) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-4 px-4 py-24 text-center sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight text-fg">Post not found</h1>
        <p className="text-sm text-fg-muted">The blog post you&apos;re looking for doesn&apos;t exist.</p>
        <Button asChild variant="secondary">
          <Link href="/blog">
            <ArrowLeft />
            Back to blog
          </Link>
        </Button>
      </div>
    );
  }

  // Related posts: up to 3 others sharing a tag (docs/pages/website/blog-post.md).
  const all = await listBlogPosts();
  const related = all
    .filter((p) => p.slug !== post.slug && p.tags.some((t) => post.tags.includes(t)))
    .slice(0, 3);

  return (
    <article className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6 sm:py-20">
      <Button asChild variant="ghost" size="sm" className="mb-8 -ml-2">
        <Link href="/blog">
          <ArrowLeft />
          Back to blog
        </Link>
      </Button>

      <header className="flex flex-col gap-4">
        {post.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {post.tags.map((t) => (
              <Tag key={t}>{t}</Tag>
            ))}
          </div>
        )}
        <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">{post.title}</h1>
        <div className="flex items-center gap-2 text-sm text-fg-subtle">
          {post.publishedDate && <span>{shortDate(post.publishedDate)}</span>}
          {post.author && <span>· By {post.author}</span>}
          {post.readTime != null && <span>· {post.readTime} min read</span>}
        </div>
      </header>

      <div className="mt-10">
        {post.content ? (
          <ArticleContent content={post.content} />
        ) : (
          <p className="text-sm leading-relaxed text-fg-muted">{post.excerpt}</p>
        )}
      </div>

      {related.length > 0 && (
        <section className="mt-16 border-t border-line pt-10">
          <h2 className="text-sm font-semibold text-fg">Related posts</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {related.map((r) => (
              <RelatedCard key={r.slug} post={r} />
            ))}
          </div>
        </section>
      )}
    </article>
  );
}

function ArticleContent({ content }: { content: string }) {
  const [beforeRoadmap, afterRoadmap] = content.split(INTEGRATION_ROADMAP_MARKER);
  const markdownClassName = "gap-5 text-base leading-7 [&_h2]:mt-7 [&_h2]:text-2xl [&_h2]:tracking-tight";

  if (afterRoadmap == null) {
    return <Markdown content={content} className={markdownClassName} />;
  }

  return (
    <>
      <Markdown content={beforeRoadmap} className={markdownClassName} />
      <IntegrationRoadmapDiagram />
      <Markdown content={afterRoadmap} className={markdownClassName} />
    </>
  );
}

function RelatedCard({ post }: { post: BlogPost }) {
  return (
    <Link
      href={`/blog/${post.slug}`}
      className="group flex flex-col gap-2 rounded-lg border border-line bg-surface-1 p-4 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
    >
      <h3 className="line-clamp-2 text-sm font-semibold text-fg">{post.title}</h3>
      {post.excerpt && <p className="line-clamp-2 text-xs leading-relaxed text-fg-muted">{post.excerpt}</p>}
    </Link>
  );
}
