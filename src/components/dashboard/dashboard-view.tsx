"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, SearchX } from "lucide-react";
import type { Project } from "@/types";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { AmbientBackdrop } from "./ambient-backdrop";
import { AppPrompt } from "./app-prompt";
import { WorkspaceNav } from "./workspace-nav";
import { RecentProjects } from "./recent-projects";
import { useWorkspace } from "@/contexts/workspace-context";
import { listProjects, listRecentProjects } from "@/lib/api/projects";
import { RECENT_PROJECTS_LIMIT } from "@/lib/config/project-filters";

/** Debounce for the network-backed search (design_system §7.3: ~250ms). */
const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_LIMIT = 12;

/**
 * Dashboard entry (docs/pages/web-app/dashboard.md — DashboardView).
 * Hero · composer · workspace nav · Recent Projects.
 *
 * Search queries the app's real data source: `listProjects`'s `search` param is
 * already wired to `?search=` on the API and to the session store. No separate
 * index, no sample data.
 */
export function DashboardView() {
  const {
    activeWorkspaceId,
    isLoading: isWorkspaceLoading,
    error: workspaceError,
    refresh: refreshWorkspaces,
  } = useWorkspace();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<Project[]>([]);
  const [isSearching, setIsSearching] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const load = () => {
      if (isWorkspaceLoading) {
        setIsLoading(true);
        return;
      }
      if (!activeWorkspaceId) {
        setProjects([]);
        setLoadError(Boolean(workspaceError));
        setIsLoading(false);
        return;
      }
      setIsLoading(true);
      setLoadError(false);
      void listRecentProjects(activeWorkspaceId, RECENT_PROJECTS_LIMIT)
        .then((items) => {
          if (!active) return;
          setProjects(items);
          setIsLoading(false);
        })
        .catch(() => {
          if (!active) return;
          setLoadError(true);
          setIsLoading(false);
        });
    };
    load();

    const onDeleted = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      if (id) {
        setProjects((prev) => prev.filter((p) => p.id !== id));
        setResults((prev) => prev.filter((p) => p.id !== id));
      }
    };
    window.addEventListener("workspaceChanged", load);
    window.addEventListener("projectDeleted", onDeleted);
    return () => {
      active = false;
      window.removeEventListener("workspaceChanged", load);
      window.removeEventListener("projectDeleted", onDeleted);
    };
  }, [activeWorkspaceId, isWorkspaceLoading, reloadKey, workspaceError]);

  // Debounced search. The `active` guard drops a response from a stale query, so
  // a slow request can never overwrite the results of a newer keystroke.
  const term = query.trim();
  React.useEffect(() => {
    if (!term) {
      setResults([]);
      setIsSearching(false);
      return;
    }
    let active = true;
    setIsSearching(true);
    const timer = setTimeout(() => {
      void listProjects({
        workspaceId: activeWorkspaceId ?? undefined,
        status: "active",
        search: term,
        limit: SEARCH_LIMIT,
      }).then((r) => {
        if (!active) return;
        setResults(r.items);
        setIsSearching(false);
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [term, activeWorkspaceId]);

  const searching = Boolean(term);
  const hasProjects = projects.length > 0;
  const retryLoad = React.useCallback(() => {
    if (workspaceError || !activeWorkspaceId) {
      void refreshWorkspaces().catch(() => undefined);
      return;
    }
    setReloadKey((value) => value + 1);
  }, [activeWorkspaceId, refreshWorkspaces, workspaceError]);

  return (
    // The backdrop lives on a FULL-WIDTH wrapper, not on the 4xl content column:
    // a vignette clipped to 896px would darken the middle of the page and stop,
    // which reads as a panel edge. It has to reach the screen.
    <div className="relative min-h-full w-full">
      <AmbientBackdrop />

      {/* Content is `relative` on purpose — the backdrop is absolutely positioned,
          and static siblings would paint UNDER it. */}
      <div className="relative z-10 mx-auto flex w-full max-w-4xl flex-col px-4 pb-16 sm:px-6">

      {/*
        1 · Hero   2 · Composer — the creation area is CENTRED in the viewport and
        sized to fill it, so the composer is what the page opens on and Recent
        Projects sits below the fold, discovered by scrolling.

        The height stops ~15rem short of the viewport rather than filling it
        exactly: that residue is deliberate, and it is what leaves the nav bar and
        the top of the project grid peeking at the bottom edge. Fill the viewport
        completely and the page reads as if it ends at the composer — the user
        never learns there is anything below.
      */}
      <section className="relative flex min-h-[calc(100dvh-15rem)] flex-col justify-center gap-6 pt-10">
        <div className="flex flex-col items-center gap-3 text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
            Build with{" "}
            {/* The landing hero's treatment: a brand gradient with a travelling
                specular highlight (.text-accent, globals.css). The inline-block
                wrapper is load-bearing, not decoration — `background-clip: text`
                falls apart if the phrase wraps across two lines, and this keeps
                "Bump AI." on one. Same class as the landing, so the two surfaces
                cannot drift apart. */}
            <span className="text-fg">Bump AI.</span>
          </h1>
        </div>
        <div className="mx-auto w-full max-w-2xl">
          <React.Suspense fallback={<div className="h-[184px] rounded-xl border border-line bg-surface-1 shadow-overlay" />}>
            <AppPrompt />
          </React.Suspense>
        </div>
      </section>

      {/* 3 · Workspace nav   4 · Recent Projects */}
      <section className="relative mt-10 flex flex-col gap-5">
        <WorkspaceNav query={query} onQueryChange={setQuery} />

        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">
            {searching ? "Search results" : "Recent Projects"}
          </h2>
          {!searching && hasProjects && (
            <Link
              href="/projects"
              className="hidden items-center gap-1 text-sm font-medium text-fg-muted transition-colors hover:text-fg sm:flex"
            >
              View all projects
              <ArrowRight className="size-4" />
            </Link>
          )}
        </div>

        {/* Result count is announced, not merely shown (design_system §7.3). */}
        <p aria-live="polite" className="sr-only">
          {searching && !isSearching
            ? `${results.length} ${results.length === 1 ? "project" : "projects"} found`
            : ""}
        </p>

        {!searching && loadError ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-danger/40 bg-surface-1 px-6 py-12 text-center">
            <p className="text-sm font-medium text-fg">We couldn&apos;t load your recent projects.</p>
            <Button type="button" variant="secondary" size="sm" onClick={retryLoad}>
              Try again
            </Button>
          </div>
        ) : searching ? (
          isSearching || results.length > 0 ? (
            <RecentProjects projects={results} isLoading={isSearching} />
          ) : (
            <div className="rounded-lg border border-line bg-surface-1">
              <EmptyState
                icon={<SearchX />}
                title="No projects match your search"
                description={`Nothing in this workspace matches “${term}”. Try a different name or keyword.`}
              />
            </div>
          )
        ) : (
          <RecentProjects projects={projects} isLoading={isLoading} />
        )}

        {!searching && hasProjects && (
          <Link
            href="/projects"
            className="flex items-center justify-center gap-2 rounded-md border border-line-strong bg-surface-2 px-4 py-2.5 text-sm font-medium text-fg transition-colors hover:bg-surface-3 sm:hidden"
          >
            View all projects
            <ArrowRight className="size-4" />
          </Link>
        )}
        </section>
      </div>
    </div>
  );
}
