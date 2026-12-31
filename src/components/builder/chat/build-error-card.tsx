"use client";

import type { ProjectDiagnostics } from '@/lib/api/builder';

export function BuildErrorCard({ diagnostics, onFix, disabled }: {
  diagnostics: ProjectDiagnostics; onFix: () => void; disabled: boolean;
}) {
  return <section aria-label="Preview needs a fix" className="mx-4 my-3 rounded-xl border border-line bg-surface-2 p-3">
    <p className="text-sm font-medium text-fg">The latest changes need a fix</p>
    <p className="mt-1 text-xs text-fg-muted">Your latest code remains in the live preview. The last successful static preview and published website are kept.</p>
    <details className="mt-2 text-xs text-fg-muted">
      <summary className="cursor-pointer">Show errors</summary>
      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{diagnostics.errors.join('\n\n')}</pre>
    </details>
    <button type="button" disabled={disabled} onClick={onFix} className="mt-3 rounded-lg bg-brand px-3 py-2 text-xs font-medium text-white disabled:opacity-50">Fix with Bump</button>
  </section>;
}
