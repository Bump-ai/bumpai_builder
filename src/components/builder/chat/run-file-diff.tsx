"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { cachedBuilderRun, getBuilderRunDiff, type BuilderRunDiff } from "@/lib/api/builder";

export function RunFileDiff({ projectId, requestId, path }: { projectId: string; requestId: string; path: string }) {
  const [pages, setPages] = React.useState([{ cursor: "", start: 0 }]);
  const [index, setIndex] = React.useState(0);
  const [attempt, setAttempt] = React.useState(0);
  const { cursor, start } = pages[index];
  const [result, setResult] = React.useState<{ cursor: string; diff?: BuilderRunDiff } | undefined>(() => {
    const diffs = cachedBuilderRun(projectId, requestId)?.prefetchedDiffs;
    return diffs && Object.hasOwn(diffs, path) ? { cursor: "", diff: diffs[path] } : undefined;
  });
  React.useEffect(() => {
    const controller = new AbortController();
    void getBuilderRunDiff(projectId, requestId, path, controller.signal, cursor || undefined).then(diff => {
      if (!controller.signal.aborted) setResult({ cursor, diff });
    }, () => {
      if (!controller.signal.aborted) setResult({ cursor });
    });
    return () => controller.abort();
  }, [projectId, requestId, path, cursor, attempt]);

  const current = result?.cursor === cursor ? result : undefined;
  const diff = current?.diff;
  const nextCursor = diff?.nextCursor;
  const total = diff ? diff.added + diff.removed : 0;
  const retry = () => {
    setResult(undefined);
    setAttempt(value => value + 1);
  };

  return <div aria-label={`Diff for ${path}`}>
    {!current && <p role="status" className="p-3 text-xs text-fg-muted">Loading diff…</p>}
    {current && !diff && <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
      <span>Couldn’t load the saved diff.</span>
      <Button size="sm" variant="secondary" onClick={retry}>Retry</Button>
    </div>}
    {diff && <>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-xs">
        <code className="min-w-0 break-all text-fg">{path}</code>
        <span className="ml-auto font-mono text-success" aria-label={`${diff.added} lines added`}>+{diff.added}</span>
        <span className="font-mono text-danger-text" aria-label={`${diff.removed} lines removed`}>−{diff.removed}</span>
      </div>
      {diff.grouped && <p className="border-b border-line px-3 py-2 text-xs text-fg-muted">Large rewrite shown as a single replacement.</p>}
      {diff.hunks.length ? <div key={cursor} className="max-h-[32rem] overflow-auto bg-surface-1">
        <table className="w-full border-collapse font-mono text-[11px] leading-5">
          <thead className="sr-only"><tr><th>Old line</th><th>New line</th><th>Change</th><th>Code</th></tr></thead>
          {diff.hunks.map((hunk, index) => {
            let oldLine = hunk.oldStart;
            let newLine = hunk.newStart;
            return <tbody key={index}>
              <tr className="bg-brand/10 text-fg-muted">
                <td colSpan={4} className="whitespace-nowrap px-3 py-1">
                  @@ -{hunk.oldLines ? hunk.oldStart : hunk.oldStart - 1},{hunk.oldLines} +{hunk.newLines ? hunk.newStart : hunk.newStart - 1},{hunk.newLines} @@
                </td>
              </tr>
              {hunk.lines.map((line, index) => {
                const mark = line[0];
                const numbers = mark === "\\" ? ["", ""] : [
                  mark === "+" ? "" : oldLine++,
                  mark === "-" ? "" : newLine++,
                ];
                const color = mark === "+" ? "bg-success/15" : mark === "-" ? "bg-danger/15" : "";
                return <tr key={index} className={color}>
                  {numbers.map((number, side) => <td key={side} className="w-px min-w-9 select-none whitespace-nowrap px-2 text-right tabular-nums text-fg-muted">{number}</td>)}
                  <td className="w-px select-none px-2" aria-hidden="true">{mark === "\\" ? "" : mark}</td>
                  <td className={`whitespace-pre pr-3 tab-[4] ${mark === "\\" ? "italic text-fg-muted" : "text-fg"}`}>{mark === "\\" ? line : line.slice(1) || " "}</td>
                </tr>;
              })}
            </tbody>;
          })}
        </table>
      </div> : <p className="p-3 text-xs text-fg-muted">No changed lines.</p>}
    </>}
    {(index > 0 || nextCursor) && <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-xs text-fg-muted">
      {diff && <span className="mr-auto">{diff.changed ? `Changes ${start + 1}–${start + diff.changed} of ${total}` : "Diff context"}</span>}
      {index > 0 && <Button size="sm" variant="secondary" onClick={() => setIndex(index - 1)}>Previous page</Button>}
      {diff && nextCursor && <Button size="sm" variant="secondary" onClick={() => {
        setPages([...pages.slice(0, index + 1), { cursor: nextCursor, start: start + diff.changed }]);
        setIndex(index + 1);
      }}>Load more</Button>}
    </div>}
  </div>;
}
