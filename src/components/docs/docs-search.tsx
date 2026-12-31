"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, FileText, Search } from "lucide-react";
import { searchProductDocs } from "@/content/help";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import styles from "./docs.module.css";

export function DocsSearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(-1);
  const resultsRef = useRef<HTMLDivElement>(null);
  const results = searchProductDocs(query);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuery("");
        setSelected(-1);
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function changeOpen(value: boolean) {
    setOpen(value);
    if (!value) { setQuery(""); setSelected(-1); }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><button type="button" className={styles.searchTrigger} aria-label="Search documentation">
        <Search size={16} aria-hidden="true" /><span>Search documentation...</span><kbd>Ctrl K</kbd>
      </button></DialogTrigger>
      <DialogContent className="max-w-[min(600px,calc(100vw-32px))] gap-0 overflow-hidden bg-surface-1 p-0">
        <DialogTitle className="sr-only">Search documentation</DialogTitle>
        <DialogDescription className="sr-only">Search Bump AI guides. Use the arrow keys and Enter to open a result.</DialogDescription>
        <div className={styles.searchField}>
          <Search size={20} aria-hidden="true" />
          <input autoFocus aria-label="Search documentation pages" role="combobox" aria-autocomplete="list" aria-expanded={results.length > 0} aria-controls="docs-search-results" aria-activedescendant={selected >= 0 ? `docs-result-${selected}` : undefined} placeholder="Search guides, features, and questions..." value={query} onChange={(event) => { setQuery(event.target.value); setSelected(-1); }} onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!results.length) return;
              const next = event.key === "ArrowDown" ? (selected + 1) % results.length : selected <= 0 ? results.length - 1 : selected - 1;
              setSelected(next);
              resultsRef.current?.querySelectorAll("a")[next]?.scrollIntoView({ block: "nearest" });
            }
            if (event.key === "Enter" && results.length) {
              event.preventDefault();
              resultsRef.current?.querySelectorAll("a")[Math.max(0, selected)]?.click();
            }
          }} />
        </div>
        <p className={styles.searchLabel} aria-live="polite">{query.trim() ? `${results.length} matching guides` : "Popular starting points"}</p>
        <div ref={resultsRef} id="docs-search-results" role="listbox" aria-label="Documentation results" className={styles.searchResults}>
          {results.map((result, index) => (
            <Link id={`docs-result-${index}`} role="option" aria-selected={selected === index} key={result.href} href={result.href} onClick={() => changeOpen(false)} onMouseEnter={() => setSelected(index)}>
              <FileText size={19} aria-hidden="true" />
              <span><small>{result.group}</small><strong>{result.title}</strong><span>{result.context}</span></span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
          ))}
          {!results.length && <div className={styles.noResults}><Search size={25} aria-hidden="true" /><strong>No guides found</strong><p>Try “credits”, “domain”, or “team”.</p><button type="button" onClick={() => { setQuery(""); setSelected(-1); }}>Clear search</button></div>}
        </div>
        <div className={styles.searchFooter}><span>↑ ↓ to navigate · Enter to open</span><span>Esc to close</span></div>
      </DialogContent>
    </Dialog>
  );
}
