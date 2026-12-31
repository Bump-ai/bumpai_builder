"use client";

import * as React from "react";
import { ChartNoAxesColumn, ChartNoAxesCombined, ChevronRight, CreditCard, Database, GitBranch, Globe, KeyRound, Network, Search, Settings, ShieldCheck, Users } from "lucide-react";
import type { BuilderMoreView, BuilderView } from "@/types";
import { cn } from "@/lib/utils";

const tools = [
  { view: "analytics", label: "Analytics", icon: ChartNoAxesCombined },
  { view: "data", label: "Database", icon: Database },
  { view: "auth", label: "Users", icon: Users },
  { view: "payments", label: "Payments", icon: CreditCard },
  { view: "domains", label: "Domains", icon: Globe },
  { view: "connectors", label: "Connectors", icon: Network },
  { view: "security", label: "Security", icon: ShieldCheck },
  { view: "usage", label: "Usage", icon: ChartNoAxesColumn },
  { view: "settings", label: "Settings", icon: Settings },
] as const;

export function isBuilderMoreView(view: BuilderView): view is BuilderMoreView {
  return view === "secrets" || view === "git" || tools.some(tool => tool.view === view);
}

export function BuilderMore({ view, onSelect, onSeo, children }: {
  view: BuilderMoreView;
  onSelect: (view: BuilderMoreView) => void;
  onSeo?: () => void;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const showSecrets = expanded || view === "secrets" || view === "git";
  const secretsId = React.useId();
  const itemClass = "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-sm font-medium text-fg-muted hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-brand aria-[current=page]:bg-surface-3 aria-[current=page]:text-fg";

  return (
    <section aria-label="More workspace" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface-1 @[580px]/more:flex-row">
      <nav aria-label="Project tools" className="flex shrink-0 gap-1 overflow-auto border-b border-line p-2 @[580px]/more:w-[202px] @[580px]/more:flex-col @[580px]/more:gap-0 @[580px]/more:border-b-0 @[580px]/more:border-r @[580px]/more:pt-5">
        {tools.map(({ view: next, label, icon: Icon }) => (
          <div key={next} className={cn("flex shrink-0 @[580px]/more:flex-col", next === "settings" && "@[580px]/more:mt-3")}>
            <div className={cn("flex items-center rounded-md", next === "settings" && view === "settings" && "bg-surface-3")}>
              <button type="button" aria-current={view === next ? "page" : undefined} className={cn(itemClass, "flex-1")}
                onClick={() => { if (next === "settings") setExpanded(true); onSelect(next); }}>
                <Icon className="size-4 shrink-0" aria-hidden />{label}
              </button>
              {next === "settings" && (
                <button type="button" aria-label={showSecrets ? "Collapse Settings" : "Expand Settings"}
                  aria-expanded={showSecrets} aria-controls={secretsId}
                  onClick={() => {
                    if (view === "secrets" || view === "git") onSelect("settings");
                    setExpanded(!showSecrets);
                  }}
                  className="grid size-8 shrink-0 place-items-center rounded-md text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-brand">
                  <ChevronRight className={cn("size-3.5", showSecrets && "rotate-90")} aria-hidden />
                </button>
              )}
            </div>
            {next === "security" && onSeo && <button type="button" className={itemClass} onClick={onSeo}>
              <Search className="size-4 shrink-0" aria-hidden />SEO &amp; AI search
            </button>}
            {next === "settings" && <div id={secretsId} hidden={!showSecrets} className="ml-1 @[580px]/more:mt-1 @[580px]/more:ml-0 @[580px]/more:pl-3">
              <button type="button" aria-current={view === "git" ? "page" : undefined} className={cn(itemClass, "w-full")}
                onClick={() => onSelect("git")}><GitBranch className="size-4 shrink-0" aria-hidden />Git</button>
              <button type="button" aria-current={view === "secrets" ? "page" : undefined} className={cn(itemClass, "w-full")}
                onClick={() => onSelect("secrets")}><KeyRound className="size-4 shrink-0" aria-hidden />Secrets</button>
            </div>}
          </div>
        ))}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{children}</div>
    </section>
  );
}
