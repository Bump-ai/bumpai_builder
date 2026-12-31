"use client";

import * as React from "react";
import { SiGithub } from "react-icons/si";
import { ChevronRight, Clock3, Coins, Copy, DollarSign, Ellipsis, Eye, FileText, List, ShoppingCart, ThumbsDown, ThumbsUp, Undo2 } from "lucide-react";
import { ShopifyProductCount } from "../connectors/shopify-connection";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { getBuilderRun, getBuilderRunSummary, restoreCheckpoint, setBuilderRunFeedback, type BuilderRunDetails } from "@/lib/api/builder";
import { Markdown } from "@/components/common/markdown";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { feedbackReasons, type FeedbackReason } from "@/lib/builder/run-feedback";
import { formatCreditValue, creditValueHelp, creditValueLabel } from "@/lib/builder/run-credit-value";

export function RunMessageActions({ projectId, requestId, title, fileCount, answers, text, canUndo, detailsOpen, onDetails, savedSource, onPreview, onRestored, children, shopifySummary }: {
  projectId: string;
  requestId: string;
  title: string;
  fileCount?: number;
  answers?: { questions: string; answer: string };
  text: string;
  canUndo: boolean;
  detailsOpen: boolean;
  onDetails: () => void;
  savedSource: boolean;
  onPreview?: () => void;
  onRestored?: () => void;
  children?: React.ReactNode;
  shopifySummary?: { label: string; count?: number; state?: string };
}) {
  const [summary, setSummary] = React.useState<BuilderRunDetails>();
  const [vote, setVote] = React.useState<"like" | "dislike" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [summaryUnavailable, setSummaryUnavailable] = React.useState(false);
  const [feedbackOpen, setFeedbackOpen] = React.useState(false);
  const [reasons, setReasons] = React.useState<FeedbackReason[]>([]);
  const [comment, setComment] = React.useState("");
  const interacted = React.useRef(false);
  const saving = React.useRef(false);
  const voteVersion = React.useRef(0);
  React.useEffect(() => {
    let active = true;
    void getBuilderRun(projectId, requestId).catch(() => { /* Opening details retries a failed preload. */ });
    void getBuilderRunSummary(projectId, requestId).then(result => {
      if (active && !interacted.current) { setSummary(result); setVote(result.feedback ?? null); }
    }, () => { /* Voting can retry when the user interacts. */ });
    return () => { active = false; };
  }, [projectId, requestId]);
  const load = async () => {
    const version = voteVersion.current;
    const result = await getBuilderRunSummary(projectId, requestId);
    setSummary(result);
    if (version === voteVersion.current && !saving.current) setVote(result.feedback ?? null);
    return result;
  };
  const report = (error: unknown) => toast({
    title: error instanceof Error ? error.message : "The run action failed.",
    variant: "destructive",
  });
  const seconds = summary ? Math.floor(summary.durationMs / 1000) : 0;
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const undo = async () => {
    setBusy(true);
    try {
      const result = await load();
      if (!result.beforeCheckpointId || !result.afterCheckpointId ||
          result.beforeCheckpointId === result.afterCheckpointId) {
        throw new Error("This run has no earlier changed checkpoint to restore.");
      }
      if (!window.confirm("Restore the project files from before this run? Chat, newer checkpoints, and database changes are preserved.")) return;
      await restoreCheckpoint(projectId, result.beforeCheckpointId);
      onRestored?.();
      toast({ title: "Checkpoint restored", variant: "success" });
    } catch (error) { report(error); }
    finally { setBusy(false); }
  };
  const rate = async (choice: "like" | "dislike", details?: { reasons: FeedbackReason[]; comment: string }) => {
    if (saving.current) return;
    voteVersion.current++;
    saving.current = true;
    interacted.current = true;
    setBusy(true);
    try {
      const current = summary ? vote : (await load()).feedback;
      const result = await setBuilderRunFeedback(projectId, requestId, !details && choice === current ? null : choice, details);
      setVote(result.feedback);
      setFeedbackOpen(false);
      setReasons([]);
      setComment("");
      toast({ title: result.feedback ? "Feedback submitted. Thank you!" : "Feedback removed", variant: "success" });
    } catch (error) { report(error); }
    finally { saving.current = false; setBusy(false); }
  };
  return <div className="space-y-3">
    {shopifySummary ? <button type="button" aria-expanded={detailsOpen} onClick={onDetails}
      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium hover:bg-surface-2">
      <ShoppingCart className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
      <span>{shopifySummary.label}<ShopifyProductCount count={shopifySummary.count} /></span>
      <ChevronRight className={`ml-auto size-4 shrink-0 text-fg-muted ${detailsOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
    </button> : <section className="overflow-hidden rounded-xl border border-line bg-surface-1">
      <div className="flex items-start gap-3 px-3 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-fg-muted"><FileText className="size-4" /></span>
        <div className="min-w-0">
          <p className="flex items-center gap-2 break-words text-sm font-medium text-fg">{requestId.startsWith('github-sync-') && <SiGithub aria-label="GitHub commit" className="size-4 shrink-0" />}{title}</p>
          {!!fileCount && <p className="mt-0.5 text-xs text-fg-muted">{fileCount} {fileCount === 1 ? "file changed" : "files changed"}</p>}
        </div>
      </div>
      {answers && <details className="mx-3 mb-3 rounded-md bg-surface-2 px-3 py-2 text-xs text-fg-muted">
        <summary className="cursor-pointer font-medium text-fg">Questions and answers</summary>
        <div className="mt-2"><Markdown content={answers.questions} /></div>
        <p className="mt-2 whitespace-pre-wrap break-words"><strong>Your answer</strong><br />{answers.answer}</p>
      </details>}
      <div className="grid grid-cols-2 gap-1 border-t border-line p-1">
        <Button variant={detailsOpen ? "secondary" : "ghost"} size="sm" aria-expanded={detailsOpen} onClick={onDetails}>
          <List />{detailsOpen ? "Hide details" : "Details"}
        </Button>
        <Button variant="ghost" size="sm" disabled={!onPreview} onClick={onPreview}><Eye />{savedSource ? "Preview" : "Latest preview"}</Button>
      </div>
    </section>}
    {children}
    <div className="flex items-center text-fg-muted [&>button]:size-7" aria-label="Response actions">
      {canUndo && <Button variant="ghost" size="icon-sm" aria-label="Undo run" disabled={busy} onClick={() => void undo()}><Undo2 /></Button>}
      <Button variant="ghost" size="icon-sm" aria-label="Like response" aria-pressed={vote === "like"} className={vote === "like" ? "text-fg [&_svg]:fill-current" : ""} disabled={busy} onClick={() => void rate("like")}><ThumbsUp /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Dislike response" aria-pressed={vote === "dislike"} className={vote === "dislike" ? "text-fg [&_svg]:fill-current" : ""} disabled={busy}
        onClick={() => { if (vote === "dislike") void rate("dislike"); else setFeedbackOpen(true); }}><ThumbsDown /></Button>
      {text && <Button variant="ghost" size="icon-sm" aria-label="Copy response" onClick={() => {
        void navigator.clipboard.writeText(text).then(() => toast({ title: "Response copied", variant: "success" }), report);
      }}><Copy /></Button>}
      <DropdownMenu onOpenChange={open => {
        if (open && !summary) {
          setSummaryUnavailable(false);
          void load().catch(() => setSummaryUnavailable(true));
        }
      }}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More options"><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem disabled={!onPreview} onSelect={onPreview}><Eye />{savedSource ? "Preview" : "Latest preview"}</DropdownMenuItem>
          <DropdownMenuSeparator />
          {summary ? <>
            <div className="flex items-center justify-between gap-4 px-2.5 py-1.5 text-xs text-fg-muted">
              <span className="flex items-center gap-2"><Clock3 className="size-4" />Worked for</span><span>{elapsed}</span>
            </div>
            {summary.creditsUsed !== undefined && <div className="flex items-center justify-between gap-4 px-2.5 py-1.5 text-xs text-fg-muted">
              <span className="flex items-center gap-2"><Coins className="size-4" />Credits used</span><span>{summary.creditsUsed.toFixed(2)}</span>
            </div>}
            {typeof summary.platformCreditValueUsd === "number" && <div className="flex items-center justify-between gap-4 px-2.5 py-1.5 text-xs text-fg-muted" title={creditValueHelp}>
              <span className="flex items-center gap-2"><DollarSign aria-hidden className="size-4" />{creditValueLabel}</span>
              <span className="tabular-nums text-fg">{formatCreditValue(summary.platformCreditValueUsd)}</span>
            </div>}
          </> : <p role="status" className="px-2.5 py-1.5 text-xs text-fg-muted">
            {summaryUnavailable ? "Run information is unavailable." : "Loading run information…"}
          </p>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <Dialog open={feedbackOpen} onOpenChange={open => { if (!busy) setFeedbackOpen(open); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Help us improve</DialogTitle>
          <DialogDescription>What could have been better about this response?</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {feedbackReasons.map(reason => <Button key={reason.id} variant={reasons.includes(reason.id) ? "secondary" : "outline"} size="sm"
            aria-pressed={reasons.includes(reason.id)} disabled={busy}
            onClick={() => setReasons(current => current.includes(reason.id) ? current.filter(id => id !== reason.id) : [...current, reason.id])}>
            {reason.label}
          </Button>)}
        </div>
        <div className="space-y-2">
          <label htmlFor={`feedback-${requestId}`} className="text-sm text-fg-muted">Additional feedback <span className="text-fg-subtle">(optional)</span></label>
          <textarea id={`feedback-${requestId}`} value={comment} maxLength={2000} disabled={busy}
            onChange={event => setComment(event.target.value)} placeholder="Tell us what went wrong…"
            className="min-h-28 w-full resize-y rounded-lg border border-line bg-surface-1 p-3 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" />
          <p className="text-right text-xs text-fg-subtle">{comment.length}/2,000</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => void rate("dislike", { reasons: [], comment: "" })}>Skip</Button>
          <Button disabled={busy} loading={busy} onClick={() => void rate("dislike", { reasons, comment })}>Submit feedback</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
