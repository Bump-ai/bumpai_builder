"use client";

import * as React from "react";
import { BookOpen } from "lucide-react";
import type { DocArticle } from "@/types";
import { listDocArticles } from "@/lib/api/docs";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { DocsHeader } from "./docs-header";
import { ArticleCard } from "./article-card";

const CATEGORIES = ["All", "General", "Technical", "Design", "Process"];

/** Guidelines index (docs/pages/web-app/docs-guidelines.md). */
export function DocsGuidelinesView() {
  const [articles, setArticles] = React.useState<DocArticle[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [tab, setTab] = React.useState("All");

  const load = React.useCallback(() => {
    setLoading(true);
    setError(false);
    return listDocArticles()
      .then(setArticles)
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const filtered = articles.filter((a) => {
    const inCat = tab === "All" || a.category === tab;
    const q = search.trim().toLowerCase();
    const inSearch = !q || a.title.toLowerCase().includes(q) || a.excerpt.toLowerCase().includes(q);
    return inCat && inSearch;
  });

  const clear = () => {
    setSearch("");
    setTab("All");
  };

  return (
    <div className="flex flex-col gap-8">
      <DocsHeader pill="Documentation" title="Guidelines" subtitle="Guides and best practices for building with Bump AI." />

      <div className="flex flex-col gap-4">
        <SearchInput value={search} onValueChange={setSearch} placeholder="Search guides…" className="max-w-md" aria-label="Search guides" />
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            {CATEGORIES.map((c) => (
              <TabsTrigger key={c} value={c}>
                {c}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {loading ? (
        <div className="grid place-items-center py-16">
          <Spinner />
        </div>
      ) : error ? (
        <EmptyState
          icon={<BookOpen />}
          title="Couldn’t load articles"
          description="Something went wrong while loading the guides."
          action={
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<BookOpen />}
          title="No articles found"
          description={
            search.trim() || tab !== "All"
              ? "No guides match your filters."
              : "Guides will appear here once the Bump AI backend is connected."
          }
          action={
            (search.trim() || tab !== "All") && (
              <Button variant="secondary" onClick={clear}>
                Clear Filters
              </Button>
            )
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filtered.map((a) => (
              <ArticleCard key={a.slug} article={a} />
            ))}
          </div>
          <p className="text-xs text-fg-subtle">
            Showing <span className="tabular-nums">{filtered.length}</span> of{" "}
            <span className="tabular-nums">{articles.length}</span> articles
          </p>
        </>
      )}
    </div>
  );
}
