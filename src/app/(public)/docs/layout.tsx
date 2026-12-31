import Link from "next/link";
import { ArrowUpRight, BookOpen } from "lucide-react";
import { DocsSidebar, DocsMobileNavigation } from "@/components/docs/docs-sidebar";
import { DocsSearch } from "@/components/docs/docs-search";
import styles from "@/components/docs/docs.module.css";

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.shell}>
      <a href="#docs-content" className={styles.skipLink}>Skip to documentation</a>
      <div className={styles.toolbar}>
        <div className={styles.toolbarInner}>
          <Link href="/docs" className={styles.toolbarTitle}><BookOpen size={17} aria-hidden="true" />Documentation</Link>
          <DocsMobileNavigation />
          <div className={styles.toolbarRight}><DocsSearch /><Link href="/contact">Get help <ArrowUpRight size={13} aria-hidden="true" /></Link></div>
        </div>
      </div>
      <div className={styles.body}>
        <DocsSidebar />
        <div className={styles.content}>{children}</div>
      </div>
    </div>
  );
}
