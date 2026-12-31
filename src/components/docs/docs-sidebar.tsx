"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, BookOpen, Menu } from "lucide-react";
import { DOC_GROUPS, PRODUCT_DOCS, docHref } from "@/content/help";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { DocsIcon } from "./docs-icon";
import styles from "./docs.module.css";

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Documentation pages" className={styles.nav}>
      {DOC_GROUPS.map((group) => (
        <div key={group} className={styles.navGroup}>
          <p>{group}</p>
          {PRODUCT_DOCS.filter((doc) => doc.group === group).map((doc) => (
            <Link key={doc.slug} href={docHref(doc.slug)} onClick={onNavigate} aria-current={pathname === docHref(doc.slug) ? "page" : undefined}>
              <DocsIcon name={doc.icon} />
              <span>{doc.slug === "quick-start" ? "Quick start" : doc.slug === "dashboard" ? "Dashboard overview" : doc.title}</span>
            </Link>
          ))}
          {group === "Resources" && <Link href="/docs/videos" onClick={onNavigate} aria-current={pathname === "/docs/videos" ? "page" : undefined}><BookOpen size={18} aria-hidden="true" /><span>Video tutorials</span></Link>}
        </div>
      ))}
      <div className={styles.sidebarHelp}>
        <strong>Have an idea in mind?</strong>
        <p>Let’s make your first app.</p>
        <Link href="/welcome" onClick={onNavigate}>Start building free <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </div>
    </nav>
  );
}

export function DocsSidebar() {
  return <aside className={styles.sidebar}><Navigation /></aside>;
}

export function DocsMobileNavigation() {
  const [open, setOpen] = useState(false);
  return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild><button type="button" className={styles.mobileNavTrigger} aria-label="Open documentation navigation"><Menu size={18} /> <span>Menu</span></button></DialogTrigger>
        <DialogContent className="left-0 top-0 h-dvh max-w-[min(340px,90vw)] translate-x-0 translate-y-0 gap-0 overflow-y-auto rounded-none p-5">
          <DialogTitle className="mb-5">Documentation</DialogTitle>
          <DialogDescription className="sr-only">Browse Bump AI guides by topic.</DialogDescription>
          <Navigation onNavigate={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
  );
}
