"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, CircleHelp, Copy, FileArchive, Globe2, Hand, Heart, Upload, X, Zap } from "lucide-react";
import { SiFramer, SiReplit, SiSquarespace, SiV0, SiWebflow, SiWix } from "react-icons/si";
import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { WebsiteImportPanel } from './website-import-panel';
import type { WebsiteImportSelection } from '@/lib/builder/website-import';

const sources = [
  { name: "Replit", host: "replit.com", icon: SiReplit, steps: ["Open the app you want to move.", "Open the options menu in the Files panel.", "Download the source as a ZIP."] },
  { name: "Manus", host: "manus.im", icon: Hand, steps: ["Open the conversation inside your existing Manus project.", "Send the export prompt below in that conversation.", "Save the ZIP Manus prepares for you."] },
  { name: "Bolt", host: "bolt.new", icon: Zap, steps: ["Open your project in Bolt.", "Find Export in the project menu.", "Download the project ZIP."] },
  { name: "Base44", host: "app.base44.com", icon: Globe2, steps: ["Open the app you want to export in Base44.", "Find the options menu in the upper-right corner.", "Select Export project as ZIP."] },
  { name: "v0", host: "v0.app", icon: SiV0, steps: ["Open your project in v0.", "Open the three-dot menu in the project header.", "Select Download ZIP."] },
  {
    name: "Lovable",
    host: "lovable.dev",
    icon: Heart,
    steps: [
      "Open the project you want to export in Lovable.",
      "In the Code editor, choose Download codebase below the file tree. You can also find it in Project settings → Git.",
      "Save the ZIP and upload it here.",
    ],
  },
] as const;
const otherMarks = [SiWix, SiSquarespace, SiWebflow, SiFramer];
const exportPrompt = `Prepare this project for migration to Bump AI. Package the app into one ZIP and give me a download link.

Include the frontend and backend source, assets, dependency manifests, and any database schema and migrations. Add a short note on the routes, integrations, and setup needed to reproduce the app.

Exclude credentials, .env values, user records, installed dependencies, and build output.`;

type Source = (typeof sources)[number];
type Stage = "sources" | "guide" | "zip" | "website" | "other";

function BumpMark() {
  return <span className="grid size-[58px] shrink-0 place-items-center rounded-2xl bg-white">
    <LogoMark className="size-9 text-violet-700" />
  </span>;
}

function SourceCard({ icon, title, subtitle, onClick, className }: {
  icon: ReactNode; title: string; subtitle: string; onClick: () => void; className?: string;
}) {
  return <button type="button" onClick={onClick} className={cn("flex min-h-[58px] items-center gap-3 rounded-xl border border-line px-2 py-2 text-left hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-brand", className)}>
    {icon}<span className="min-w-0"><span className="block text-sm font-semibold">{title}</span><span className="block text-xs text-fg-muted">{subtitle}</span></span>
  </button>;
}

const tile = "grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-surface-3 text-fg-muted [&_svg]:size-[18px]";

export function ProjectImportDialog({ onClose, onImport, onWebsite }: {
  onClose: () => void; onImport: (file: File) => Promise<void>; onWebsite: (selection: WebsiteImportSelection, signal?: AbortSignal) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [stage, setStage] = useState<Stage>(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('websiteImport') ? 'website' : 'sources');
  const [source, setSource] = useState<Source>();
  const [previous, setPrevious] = useState<Stage>("sources");
  const [file, setFile] = useState<File>();
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  function go(next: Stage) {
    setStage(next);
    setError("");
    setCopied(false);
    requestAnimationFrame(() => heading.current?.focus());
  }

  function choose(selected?: File) {
    setError("");
    setFile(undefined);
    if (!selected) return;
    if (!/\.zip$/i.test(selected.name) || !selected.size) return setError("Choose a non-empty ZIP file.");
    if (selected.size > 250_000_000) return setError("Choose a ZIP that is 250 MB or smaller.");
    setFile(selected);
  }

  function openImport(next: "zip" | "website") {
    setPrevious(stage);
    go(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (stage === "zip" && !file) return;
    setBusy(true);
    setError("");
    try {
      if (stage === "zip" && file) await onImport(file);
    } catch (reason) {
      setError(reason instanceof TypeError ? "Enter a valid public website URL." :
        reason instanceof Error ? reason.message : "The project could not be imported.");
    } finally { setBusy(false); }
  }

  const Mark = source?.icon ?? (stage === "zip" ? FileArchive : stage === "other" ? CircleHelp : Globe2);
  const title = stage === "guide" ? `Export your project from ${source?.name}`
    : stage === "zip" ? source ? `Upload your ${source.name} export` : "Upload your project"
    : stage === "website" ? "Import website" : stage === "other" ? "Import from another platform" : "Import a project";
  const description = stage === "guide" ? source?.name === "Manus" ? "Ask Manus for a source archive, then upload it here."
    : source?.name === "Lovable" ? "Download your codebase with a paid Lovable plan and edit access."
    : `Follow these steps in ${source?.name} to export your code.`
    : stage === "zip" ? source ? `Add the ZIP you saved from ${source.name}.` : "Choose a ZIP that contains your project’s source code."
    : stage === "website" ? "Choose public website pages to rebuild in an editable Bump AI project."
    : stage === "other" ? "Bring a site from Wix, Squarespace, Webflow, Framer, or another builder."
    : "Choose where your app lives to see how to bring it into Bump AI.";

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent hideClose className="max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-[674px] gap-0 overflow-y-auto rounded-[25px] p-0"
      onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}>
      <div className="relative flex min-h-32 items-center justify-center gap-5 border-b border-white/15 bg-[linear-gradient(to_top,#28252b,transparent),linear-gradient(105deg,#8e4a37,#713e72_50%,#3b5092)] px-10 py-6 text-white">
        <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg hover:bg-white/15 focus-visible:outline-2 disabled:opacity-50"><X className="size-4" /></button>
        {stage === "sources" ? <>
          <div className="hidden items-center gap-5 text-white/80 sm:flex">{sources.slice(0, 4).map(({ name, icon: Icon }) => <Icon key={name} className="size-5" aria-hidden />)}</div>
          <BumpMark />
          <div className="hidden items-center gap-5 text-white/80 sm:flex">
            {sources.slice(4).map(({ name, icon: Icon }) => <Icon key={name} className="size-5" aria-hidden />)}
            {otherMarks.slice(0, 3).map((Icon, i) => <Icon key={i} className="size-5" aria-hidden />)}
          </div>
        </> : <>
          <span className="grid size-[58px] place-items-center rounded-2xl bg-white text-neutral-900"><Mark className="size-6" aria-hidden /></span>
          <span aria-hidden className="flex gap-1.5 text-white/50">{[0, 1, 2].map(i => <span key={i} className="size-1.5 rounded-full bg-current" />)}</span>
          <BumpMark />
        </>}
      </div>
      <form onSubmit={submit} className="space-y-4 p-5 sm:p-6">
        <header className="space-y-2"><DialogTitle tabIndex={-1} ref={heading} className="outline-none">{title}</DialogTitle><DialogDescription>{description}</DialogDescription></header>
        {stage === "sources" && <>
          <section aria-label="App builders"><h3 className="mb-1 text-sm font-semibold">App builders</h3>
            <div className="grid gap-1.5 sm:grid-cols-2">{sources.map(item => <SourceCard key={item.name}
              icon={<span className={tile}><item.icon aria-hidden /></span>} title={item.name} subtitle={item.name === "Manus" ? "Export with a prompt" : "Export as ZIP"}
              onClick={() => { setSource(item); go("guide"); }} />)}</div>
          </section>
          <section aria-label="Everything else"><h3 className="mb-1 text-sm font-semibold">Everything else</h3>
            <div className="grid gap-1.5 sm:grid-cols-2">
              <SourceCard icon={<span className={tile}><Globe2 /></span>} title="Website" subtitle="Paste a website URL" onClick={() => openImport("website")} />
              <SourceCard icon={<span className={tile}><FileArchive /></span>} title="Upload code" subtitle="Upload a ZIP" onClick={() => openImport("zip")} />
              <SourceCard className="sm:col-span-2" icon={<span className="flex shrink-0 -space-x-1.5 pl-1">{otherMarks.map((Icon, i) => <span className={cn(tile, "size-9 odd:-rotate-6 even:rotate-6")} key={i}><Icon aria-hidden /></span>)}</span>}
                title="Other platforms" subtitle="Wix, Squarespace, Webflow, Framer, and more" onClick={() => go("other")} />
            </div>
          </section>
        </>}
        {stage === "guide" && source && <>
          <ol className="space-y-1.5">{source.steps.map((step, i) => <li key={step} className="flex min-h-[58px] flex-wrap items-center gap-3 rounded-xl border border-line p-2">
            <span className={cn(tile, "font-medium")}>{i + 1}</span>
            <span className="min-w-36 flex-1 text-sm font-semibold">{step}</span>
            {i === 0 && <Button asChild size="sm" variant="outline"><a href={`https://${source.host}`} target="_blank" rel="noreferrer">Open {source.host}<ArrowUpRight /></a></Button>}
          </li>)}</ol>
          {source.name === "Lovable" && <div className="space-y-2 rounded-xl border border-line bg-surface-3 p-3 text-xs leading-5 text-fg-muted">
            <p>Using Lovable Free? Connect your project to GitHub in Project settings → Git. In the synced repository, choose Code → Download ZIP, then upload that file here.</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <a className="text-brand-text underline underline-offset-2" href="https://docs.lovable.dev/features/code-mode#download-your-projects-codebase" target="_blank" rel="noreferrer">Lovable export docs</a>
              <a className="text-brand-text underline underline-offset-2" href="https://docs.lovable.dev/integrations/github" target="_blank" rel="noreferrer">GitHub sync setup</a>
            </div>
          </div>}
          {source.name === "Manus" && <div className="space-y-3 rounded-xl border border-line bg-surface-3 p-3">
            <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-5 text-fg">{exportPrompt}</pre>
            <Button size="sm" variant="outline" type="button" onClick={async () => {
              try { await navigator.clipboard.writeText(exportPrompt); setCopied(true); setError(""); }
              catch { setError("Couldn’t copy the prompt. You can select the text and copy it."); }
            }}><Copy />{copied ? "Copied" : "Copy prompt"}</Button>
          </div>}
        </>}
        {stage === "zip" && <>
          <input ref={input} hidden type="file" accept=".zip,application/zip" onChange={event => { choose(event.target.files?.[0]); event.target.value = ""; }} />
          <div onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
            onDrop={event => { event.preventDefault(); setDragging(false); if (!busy) choose(event.dataTransfer.files[0]); }}
            className={cn("flex min-h-[165px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong bg-surface-3 px-4 py-5 text-center", dragging && "border-brand bg-brand/10")}>
            {file ? <FileArchive className="size-5 text-fg-muted" /> : <Upload className="size-5 text-fg-muted" />}
            <p className="max-w-full truncate text-sm font-semibold">{file?.name ?? "Drop your ZIP here"}</p>
            <p className="text-xs text-fg-muted" aria-live="polite">{busy ? "Uploading and inspecting source…" : file ? "Ready to import" : "or browse · ZIP up to 250 MB"}</p>
            <div className="mt-1 flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>{file ? "Replace file" : "Choose file"}</Button>
              {file && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => choose()}>Remove</Button>}
            </div>
          </div>
          <p className="text-xs text-fg-muted">Leave out .env files, node_modules, and build output. The first Builder run uses your usual build credits.</p>
        </>}
        {stage === "website" && <WebsiteImportPanel onImport={onWebsite} onBusy={setBusy} />}
        {stage === "other" && <div className="grid gap-1.5 sm:grid-cols-2">
          <SourceCard icon={<span className={tile}><Globe2 /></span>} title="Website" subtitle="Use a public page as a reference" onClick={() => openImport("website")} />
          <SourceCard icon={<span className={tile}><FileArchive /></span>} title="Upload code" subtitle="Use a source export if available" onClick={() => openImport("zip")} />
        </div>}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        {stage !== "sources" && <footer className="flex items-center justify-between gap-2 pt-2">
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => {
            setFile(undefined);
            if (stage === "zip" || stage === "website") go(previous);
            else { setSource(undefined); go("sources"); }
          }}>Back</Button>
          {stage === "guide" && <Button type="button" size="sm" variant="secondary" onClick={() => openImport("zip")}>Upload the ZIP</Button>}
          {stage === "zip" && <Button type="submit" size="sm" variant="secondary" disabled={!file || busy}>{busy ? "Importing…" : "Start import"}</Button>}
        </footer>}
      </form>
    </DialogContent>
  </Dialog>;
}
