"use client";

import { useEffect, useState } from "react";
import { Check, Copy, List } from "lucide-react";
import styles from "./docs.module.css";

export function CopyButton({ text, label = "Copy page" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timeout = setTimeout(() => setState("idle"), 2500);
    return () => clearTimeout(timeout);
  }, [state]);
  return <button type="button" className={styles.copyButton} onClick={async () => {
    try { await navigator.clipboard.writeText(text); setState("copied"); }
    catch { setState("failed"); }
  }} aria-label={label}><span aria-hidden="true">{state === "copied" ? <Check size={14} /> : <Copy size={14} />}</span><span role="status">{state === "copied" ? "Copied!" : state === "failed" ? "Couldn’t copy" : label}</span></button>;
}

export function DocsTableOfContents({ sections }: { sections: { id: string; title: string }[] }) {
  const [active, setActive] = useState(sections[0]?.id ?? "");
  useEffect(() => {
    const update = () => {
      let current = sections[0]?.id ?? "";
      for (const section of sections) {
        const element = document.getElementById(section.id);
        if (element && element.getBoundingClientRect().top <= 175) current = section.id;
      }
      setActive(current);
    };
    let frame = 0;
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", onScroll); };
  }, [sections]);

  const links = sections.map((section) => <a key={section.id} href={`#${section.id}`} aria-current={active === section.id ? "location" : undefined} onClick={() => setActive(section.id)}>{section.title}</a>);
  return <aside className={styles.toc} aria-label="On this page"><div className={styles.desktopToc}><p><List size={14} aria-hidden="true" /> On this page</p><nav>{links}</nav><div className={styles.tocHelp}><span>Building something new?</span><a href="/docs/quick-start">Start with the quick guide <span aria-hidden="true">↗</span></a></div></div><details className={styles.mobileToc}><summary><List size={15} aria-hidden="true" /> On this page</summary><nav>{links}</nav></details></aside>;
}
