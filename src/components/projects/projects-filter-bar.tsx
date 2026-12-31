"use client";

import * as React from "react";
import { ArrowLeft, Check, ChevronDown, ChevronRight, Clock, Eye, Folder, Globe, LayoutGrid, List, MousePointerClick, Pin, User, X } from "lucide-react";
import type { UseProjects } from "@/hooks/use-projects";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SORT_FIELDS, VISIBILITY_OPTIONS, orderLabels } from "@/lib/config/project-filters";
import { cn } from "@/lib/utils";

const sections = [
  { label: "Owner", icon: User },
  { label: "Folder", icon: Folder },
  { label: "Visibility", icon: Eye },
  { label: "Publish status", icon: Globe },
] as const;
type Section = (typeof sections)[number]["label"];
type Choice = { id?: string; label: string; selected: boolean; choose: () => void };
const publication = { published: "All published", private: "Privately published", public: "Publicly published", unpublished: "Not published" } as const;
const pill = "h-8 gap-1.5 rounded-full px-3 text-[13px]";
const row = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-fg hover:bg-surface-3 focus-visible:bg-surface-3 focus-visible:outline-none";

export function ProjectsFilterBar({ state: p }: { state: UseProjects }) {
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [section, setSection] = React.useState<Section>();
  const [query, setQuery] = React.useState("");
  const filterSearch = React.useRef<HTMLInputElement>(null);
  const orders = orderLabels(p.sortBy);
  const chooseOwner = (scope: "mine" | "shared" | null, creatorId?: string) => {
    if (creatorId) p.setCreatorId(creatorId);
    else p.clearCreator();
    if (p.scope === "published" && scope) p.setPublishStatus("published");
    p.setScope(scope ?? (p.scope === "published" ? "published" : null));
  };
  const changePublication = (value: typeof p.publishStatus) => {
    if (p.scope === "published") p.setScope(null);
    p.setPublishStatus(value);
    if (value !== "all" && value !== "published") p.setVisibility("all");
  };
  const changeVisibility = (value: typeof p.visibility) => {
    if (value !== "all" && p.publishStatus !== "all" && p.publishStatus !== "published") p.setPublishStatus("all");
    p.setVisibility(value);
  };
  const choices: Record<Section, Choice[]> = {
    Owner: [
      { label: "All owners", selected: !p.creatorId && p.scope !== "mine" && p.scope !== "shared", choose: () => chooseOwner(null) },
      { label: "Created by me", selected: p.scope === "mine", choose: () => chooseOwner("mine") },
      { label: "Shared with me", selected: p.scope === "shared", choose: () => chooseOwner("shared") },
      ...p.creators.map(creator => ({
        id: creator.id, label: creator.name, selected: p.creatorId === creator.id && p.scope !== "mine" && p.scope !== "shared",
        choose: () => chooseOwner(null, creator.id),
      })),
    ],
    Folder: [
      { label: "All folders", selected: !p.activeFolderId, choose: () => p.openFolder(null) },
      ...p.folders.map(folder => ({ id: folder.id, label: folder.name, selected: p.activeFolderId === folder.id, choose: () => p.openFolder(folder.id) })),
    ],
    Visibility: VISIBILITY_OPTIONS.filter(option => option.value !== "not_published").map(option => ({
      label: option.value === "all" ? "Any visibility" : option.label,
      selected: p.visibility === option.value,
      choose: () => changeVisibility(option.value),
    })),
    "Publish status": [
      { label: "Any publish status", selected: p.publishStatus === "all" && p.scope !== "published", choose: () => changePublication("all") },
      ...(Object.keys(publication) as (keyof typeof publication)[]).map(value => ({
        label: publication[value], selected: p.publishStatus === value || (value === "published" && p.scope === "published"), choose: () => changePublication(value),
      })),
    ],
  };
  const chips = [
    p.creatorId && { label: p.creators.find(creator => creator.id === p.creatorId)?.name ?? "Owner", clear: p.clearCreator },
    p.visibility !== "all" && { label: VISIBILITY_OPTIONS.find(option => option.value === p.visibility)?.label ?? "Visibility", clear: () => p.setVisibility("all") },
    p.publishStatus !== "all" && { label: publication[p.publishStatus], clear: () => p.setPublishStatus("all") },
    p.pinnedOnly && { label: "Pinned", clear: () => p.setPinnedOnly(false) },
    p.recentOnly && { label: "Recent projects", clear: () => p.setRecentOnly(false) },
  ].filter((chip): chip is { label: string; clear: () => void } => Boolean(chip));
  const filterCount = chips.length + Number(Boolean(p.activeFolderId)) + Number(Boolean(p.scope));
  const matching = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const matchingChoices = section ? choices[section].filter(choice => matching(choice.label)) : null;
  const openSection = (next?: Section) => {
    setSection(next);
    setQuery("");
    filterSearch.current?.focus();
  };
  const closeFilter = () => { setFilterOpen(false); setSection(undefined); setQuery(""); };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <SearchInput aria-label="Search projects" value={p.searchTerm} onValueChange={p.setSearchTerm}
          onKeyDown={event => { if (event.key === "Enter") p.submitSearch(); }}
          placeholder="Search projects…" className="w-full sm:w-80"
          inputClassName="h-8 rounded-full border-line bg-transparent text-[13px]" />
        <Popover open={filterOpen} onOpenChange={open => open ? setFilterOpen(true) : closeFilter()}>
          <PopoverTrigger asChild>
            <Button variant="secondary" size="sm" className={pill}>Filter{filterCount > 0 && <span className="text-fg-muted">{filterCount}</span>}<ChevronDown className="!size-3" /></Button>
          </PopoverTrigger>
          <PopoverContent aria-label="Filter projects" align="start" sideOffset={4} className="w-56 max-w-[calc(100vw-1.5rem)] rounded-xl p-1.5">
            {section && <button type="button" className={cn(row, "font-medium")} onClick={() => openSection()}><ArrowLeft className="size-3.5" />{section}</button>}
            <SearchInput ref={filterSearch} aria-label={section ? `Search ${section.toLowerCase()}` : "Filter projects"} value={query} onValueChange={setQuery}
              placeholder={section ? `Search ${section.toLowerCase()}…` : "Filter projects…"}
              inputClassName="h-8 border-0 bg-transparent text-[13px]" className="mb-1 border-b border-line" />
            <div className="max-h-64 overflow-y-auto">
              {matchingChoices ? matchingChoices.length ? matchingChoices.map(choice => (
                <button key={choice.id ?? choice.label} type="button" aria-pressed={choice.selected} className={row} onClick={() => { choice.choose(); closeFilter(); }}>
                  <span className="min-w-0 flex-1 truncate">{choice.label}</span>{choice.selected && <Check className="size-3.5 text-brand-text" />}
                </button>
              )) : <p className="px-2 py-2 text-xs text-fg-muted">No matching filters</p> : <>
                {sections.filter(item => matching(item.label)).map(({ label, icon: Icon }) => (
                  <button key={label} type="button" className={row} onClick={() => openSection(label)}>
                    <Icon className="size-3.5 text-fg-muted" /><span className="flex-1">{label}</span><ChevronRight className="size-3.5 text-fg-subtle" />
                  </button>
                ))}
                {matching("Pinned") && <button type="button" className={row} aria-pressed={p.pinnedOnly} onClick={() => { p.setPinnedOnly(!p.pinnedOnly); closeFilter(); }}>
                  <Pin className="size-3.5 text-fg-muted" /><span className="flex-1">Pinned</span>{p.pinnedOnly && <Check className="size-3.5 text-brand-text" />}
                </button>}
                {matching("Recent projects") && <button type="button" className={row} aria-pressed={p.recentOnly} onClick={() => { p.setRecentOnly(!p.recentOnly); closeFilter(); }}>
                  <Clock className="size-3.5 text-fg-muted" /><span className="flex-1">Recent projects</span>{p.recentOnly && <Check className="size-3.5 text-brand-text" />}
                </button>}
              </>}
            </div>
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild><Button variant="secondary" size="sm" className={pill}>View<ChevronDown className="!size-3" /></Button></PopoverTrigger>
          <PopoverContent aria-label="Project view" align="start" sideOffset={4} className="w-52 max-w-[calc(100vw-1.5rem)] rounded-xl p-1.5">
            <SegmentedControl size="sm" value={p.viewMode}
              onValueChange={value => p.setViewMode(value === "list" ? "list" : "grid")}
              className="mb-1 flex w-full rounded-full [&_[role=tab]]:flex-1 [&_[role=tab]]:justify-center [&_[role=tab]]:rounded-full"
              options={[{ value: "list", label: "List", icon: <List /> }, { value: "grid", label: "Grid", icon: <LayoutGrid /> }]} />
            <fieldset className="border-t border-line pt-1">
              <legend className="sr-only">Sort by</legend><p aria-hidden className="px-2 py-1.5 text-xs text-fg-muted">Sort by</p>
              {SORT_FIELDS.map(field => <ViewChoice key={field.value} group="project-sort" label={field.label} selected={field.value === p.sortBy}
                onSelect={() => p.setSort(field.value, p.sortOrder)} />)}
            </fieldset>
            <fieldset className="border-t border-line pt-1">
              <legend className="sr-only">Order</legend><p aria-hidden className="px-2 py-1.5 text-xs text-fg-muted">Order</p>
              <ViewChoice group="project-order" label={orders.desc} selected={p.sortOrder === "desc"} onSelect={() => p.setSort(p.sortBy, "desc")} />
              <ViewChoice group="project-order" label={orders.asc} selected={p.sortOrder === "asc"} onSelect={() => p.setSort(p.sortBy, "asc")} />
            </fieldset>
          </PopoverContent>
        </Popover>
        {!p.isSelectionMode && (
          <Button variant="ghost" size="sm" onClick={p.enterSelectionMode} className="ml-auto hidden rounded-full sm:inline-flex"><MousePointerClick /> Select</Button>
        )}
      </div>
      {chips.length > 0 && <div className="flex flex-wrap gap-1.5">
        {chips.map(chip => (
          <button key={chip.label} type="button" aria-label={`Clear ${chip.label} filter`} onClick={chip.clear}
            className="flex h-6 items-center gap-1.5 rounded-full border border-line px-2 text-xs text-fg-muted hover:bg-surface-3">
            {chip.label}<X className="size-3" />
          </button>
        ))}
      </div>}
    </div>
  );
}

function ViewChoice({ group, label, selected, onSelect }: { group: string; label: string; selected: boolean; onSelect: () => void }) {
  return <label className={cn(row, "cursor-pointer focus-within:bg-surface-3")}>
    <input type="radio" name={group} className="sr-only" checked={selected} onChange={onSelect} />
    <span className="flex-1">{label}</span>{selected && <Check className="size-3.5 text-brand-text" />}
  </label>;
}
