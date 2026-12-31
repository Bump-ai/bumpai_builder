import { publicCanonical } from "@/lib/content/public-seo";
import type { Metadata } from "next";
import { getAboutContent } from "@/lib/api/content";
import { FeatureIcon } from "@/components/site/feature-icon";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/common/markdown";

export const metadata: Metadata = {
  alternates: publicCanonical("/about"),
  title: "About",
  description:
    "Learn about Bump AI's mission to make building with AI affordable and accessible to everyone.",
};

export default async function AboutPage() {
  const about = await getAboutContent();

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-16 sm:px-6 sm:py-20">
      <header className="flex flex-col items-center gap-3 text-center">
        <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
          {about.hero.title || "About"}
        </h1>
        {about.hero.subtitle && <p className="max-w-2xl text-base text-fg-muted">{about.hero.subtitle}</p>}
      </header>

      <div className="mt-12 flex flex-col gap-16">
        {about.story && (
          <section className="flex flex-col gap-4">
            {about.story.title && <h2 className="text-xl font-semibold tracking-tight text-fg">{about.story.title}</h2>}
            <Markdown content={about.story.content} />
          </section>
        )}

        {about.values.length > 0 && (
          <section className="flex flex-col gap-6">
            <h2 className="text-xl font-semibold tracking-tight text-fg">What drives us</h2>
            <div className="grid gap-5 sm:grid-cols-2">
              {about.values.map((value) => (
                <div
                  key={value.title}
                  className="flex flex-col gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover"
                >
                  <span className="grid size-10 place-items-center rounded-md border border-line bg-surface-2 text-fg [&_svg]:size-[18px]">
                    <FeatureIcon name={value.icon} />
                  </span>
                  <p className="text-sm font-semibold text-fg">{value.title}</p>
                  <p className="text-sm text-fg-muted">{value.description}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {about.vision && (
          <section className="rounded-xl border border-line bg-surface-2 p-8">
            {about.vision.title && <h2 className="mb-3 text-xl font-semibold tracking-tight text-fg">{about.vision.title}</h2>}
            <Markdown content={about.vision.content} />
          </section>
        )}

        {about.cta && (
          <section className="flex flex-col items-center gap-4 rounded-xl border border-line bg-surface-1 px-6 py-12 text-center shadow-card">
            <h2 className="text-xl font-semibold tracking-tight text-fg">{about.cta.title}</h2>
            {about.cta.subtitle && <p className="max-w-md text-sm text-fg-muted">{about.cta.subtitle}</p>}
            {about.cta.email && (
              <Button asChild>
                <a href={`mailto:${about.cta.email}`}>{about.cta.email}</a>
              </Button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
