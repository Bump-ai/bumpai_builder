"use client";

import { FileCode2, Pencil, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { oneDark } from "react-syntax-highlighter/dist/esm/styles/prism";
import type { ProjectFile } from "@/types";

const LANGUAGE_ALIASES: Record<string, string> = {
  cjs: "javascript",
  css: "css",
  html: "xml",
  js: "javascript",
  jsx: "jsx",
  json: "json",
  md: "markdown",
  mjs: "javascript",
  scss: "scss",
  sh: "bash",
  sql: "sql",
  svg: "markup",
  ts: "typescript",
  tsx: "tsx",
  txt: "text",
  vue: "markup",
  xml: "markup",
  yaml: "yaml",
  yml: "yaml",
};

/**
 * Source viewer and editor. Theme-aware monospace with line
 * numbers; "Select a file to view its code" when nothing is selected.
 */
export function CodeViewer({ file, loading, value, canEdit = false, saving = false, saveDisabled = false, workspaceStarting = false, conflict = false, onEdit, onChange, onSave, onDiscard }: {
  file: ProjectFile | null; loading?: boolean; value?: string; canEdit?: boolean; saving?: boolean; saveDisabled?: boolean; workspaceStarting?: boolean; conflict?: boolean;
  onEdit?: () => void; onChange?: (value: string) => void; onSave?: () => void; onDiscard?: () => void;
}) {
  if (loading) {
    return (
      <div className="grid size-full place-items-center text-sm text-fg-subtle">Loading file…</div>
    );
  }

  if (!file) {
    return (
      <div className="grid size-full place-items-center">
        <div className="flex max-w-xs flex-col items-center gap-3 text-center">
          <span className="grid size-12 place-items-center rounded-xl border border-line bg-surface-2 text-fg-subtle">
            <FileCode2 className="size-5" />
          </span>
          <p className="text-sm text-fg-subtle">Select a file to view its code.</p>
        </div>
      </div>
    );
  }

  const language = LANGUAGE_ALIASES[file.language?.toLowerCase() ?? ""] ?? "text";

  return (
    <div className="flex size-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-muted">{file.path}</span>
        {value === undefined ? <Button type="button" size="sm" variant="secondary" disabled={!canEdit} onClick={onEdit}><Pencil aria-hidden />Edit file</Button> : <>
          <span className="text-xs text-fg-subtle">{value !== file.content ? 'Unsaved changes' : 'Editing'}</span>
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={onDiscard} title="Discard your unsaved edits and load the latest saved file"><RotateCcw aria-hidden />Discard changes</Button>
          <Button type="button" size="sm" disabled={saving || saveDisabled || !canEdit} loading={saving} onClick={onSave}>{!saving && <Save aria-hidden />}{saving ? 'Saving…' : 'Save changes'}</Button>
        </>}
      </div>
      {conflict ? <p role="status" className="px-4 py-2 text-xs text-fg-muted">This file changed outside the editor. Your draft is kept. Use Discard changes to load the latest saved version.</p> : null}
      {value !== undefined && saveDisabled && !workspaceStarting ? <p className="px-4 py-2 text-xs text-fg-muted">You can keep editing. Save after the agent finishes or stops.</p> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {value !== undefined ? <textarea aria-label={`Edit ${file.path}`} value={value} disabled={saving} spellCheck={false}
          onChange={event => onChange?.(event.target.value)}
          onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 's') { event.preventDefault(); if (!saveDisabled && !saving) onSave?.(); } }}
          className="size-full min-h-80 resize-none whitespace-pre bg-transparent p-4 font-mono text-xs leading-relaxed text-fg outline-none" /> : <SyntaxHighlighter
          language={language}
          style={oneDark}
          showLineNumbers
          wrapLongLines
          customStyle={{
            minHeight: "100%",
            margin: 0,
            padding: "0.75rem 1rem",
            background: "transparent",
            fontSize: "0.75rem",
            lineHeight: "1.625",
          }}
          codeTagProps={{ className: "font-mono" }}
          lineNumberStyle={{
            minWidth: "2.5rem",
            marginRight: "1rem",
            paddingRight: "0.75rem",
            borderRight: "1px solid var(--color-line)",
            color: "var(--color-fg-disabled)",
            userSelect: "none",
          }}
        >
          {file.content}
        </SyntaxHighlighter>}
      </div>
    </div>
  );
}
