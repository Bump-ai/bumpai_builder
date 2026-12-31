"use client";
import * as React from "react";
import { Check, ChevronRight, Copy } from "lucide-react";
import type { ConnectorTimelineDetail } from "@/lib/builder/run-timeline";
import { openSearchConnector, SearchConsoleIcon } from "../connectors/search-console-connection";
import { SiGithub } from 'react-icons/si';
import { openGitHubConnector } from '../connectors/github-api-connection';

export function ConnectorCallDetails({ detail }: { detail: ConnectorTimelineDetail }) {
  return <div className="space-y-3 p-3 text-xs">
    <p className="text-sm text-fg">{detail.text}</p>
    <div className="flex flex-wrap items-center gap-2">{detail.connector === 'GitHub API' ? <SiGithub className="size-4" aria-hidden /> : <span className="[&>span]:size-5 [&_svg]:size-4"><SearchConsoleIcon /></span>}
      <span className="font-semibold">{detail.connector}</span>
      <button type="button" onClick={() => detail.connector === 'GitHub API' ? openGitHubConnector(detail.connectionId) : openSearchConnector(detail.connectionId)} className="text-fg-muted underline underline-offset-2">{detail.connectionName}</button>
    </div>
    <div className="flex items-start gap-2"><span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-mono text-blue-400">{detail.method}</span><code className="min-w-0 break-all py-0.5">{detail.path}</code></div>
    {detail.headers && Object.keys(detail.headers).length > 0 && <RequestBlock title="Headers" text={Object.entries(detail.headers).map(([key, value]) => `${key}: ${value}`).join('\n')} />}
    {detail.body !== undefined && <RequestBlock title="Request body" text={JSON.stringify(detail.body, null, 2)} />}
    {detail.outcome && <p className="border-t border-line pt-2 text-fg-muted">{detail.outcome}</p>}
  </div>;
}

function RequestBlock({ title, text }: { title: string; text: string }) {
  const [copied, setCopied] = React.useState(false);
  const [error, setError] = React.useState(false);
  return <details open className="group/request">
    <summary className="flex cursor-pointer list-none items-center gap-1 text-fg-muted [&::-webkit-details-marker]:hidden"><ChevronRight className="size-3 group-open/request:rotate-90" />{title}</summary>
    <div className="relative mt-2 rounded-md border border-line bg-surface-1">
      <button type="button" aria-label={`${copied ? 'Copied' : 'Copy'} ${title.toLowerCase()}`} className="absolute right-2 top-2 rounded p-1 text-fg-muted hover:bg-surface-3" onClick={() => {
        void navigator.clipboard.writeText(text).then(() => { setCopied(true); setError(false); }, () => setError(true));
      }}>{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}</button>
      <pre className="max-h-72 overflow-auto p-3 pr-10 text-xs leading-6"><code>{text}</code></pre>
    </div>
    {error && <p role="status" className="mt-1 text-fg-muted">Copy unavailable. Select and copy the text instead.</p>}
  </details>;
}
