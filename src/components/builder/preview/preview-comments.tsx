"use client";

import * as React from "react";
import { AtSign, Check, ChevronLeft, CircleCheck, Forward, MessageCircle, Pencil, Redo2, Send, Smile, Trash2, Undo2, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { previewCommentsApi, type PreviewCommentsApi } from "@/lib/api/preview-interactions";
import { previewImage, previewReactions, type PreviewAnchor, type PreviewComment, type PreviewCommentMessage, type PreviewCommentUpdate, type PreviewPoint } from "@/lib/builder/preview-interactions";
import { cn } from "@/lib/utils";

export type CommentDraft = { id: string; route: string; anchor: PreviewAnchor; point: PreviewPoint; image?: string; capturing?: boolean };
export type PreviewCollaborator = { id: string; name: string };

const iconButton = "grid size-7 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 [&>svg]:size-4";
const popover = "pointer-events-auto absolute z-10 w-[min(290px,calc(100%-16px))] rounded-xl border border-line bg-surface-1 p-3 text-fg shadow-overlay";

export function PreviewComments({ projectId, mock, viewerId, canEdit, canComment, canModerate, guest, commentsApi, initialThreadId, collaborators, route, draft, onCancel, onNavigate, onSendToChat, send, pins, width, height, placing }: {
  projectId: string;
  mock: boolean;
  viewerId: string;
  canEdit: boolean;
  canComment: boolean;
  canModerate: boolean;
  guest?: boolean;
  commentsApi?: PreviewCommentsApi;
  initialThreadId?: string;
  collaborators: PreviewCollaborator[];
  route: string;
  draft: CommentDraft | null;
  onCancel: () => void;
  onNavigate?: (route: string) => void;
  onSendToChat?: (thread: PreviewComment) => void;
  send: (data: object) => void;
  pins: Record<string, PreviewPoint & { lost?: boolean }>;
  width: number;
  height: number;
  placing: boolean;
}) {
  const api = React.useMemo(() => commentsApi ?? previewCommentsApi(projectId, mock, viewerId), [commentsApi, projectId, mock, viewerId]);
  const [threads, setThreads] = React.useState<PreviewComment[]>([]);
  const [thread, setThread] = React.useState<PreviewComment | null>(null);
  const [showAll, setShowAll] = React.useState(false);
  const [showResolved, setShowResolved] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [sort, setSort] = React.useState("newest");
  const readKey = "bump:preview-comments-read:" + projectId + ":" + viewerId;
  const [seen, setSeen] = React.useState<Record<string, string>>(() => {
    try { return JSON.parse(window.localStorage.getItem(readKey) || "{}") ?? {}; } catch { return {}; }
  });
  const [error, setError] = React.useState("");
  const [working, setWorking] = React.useState(false);
  const editVersion = React.useRef(0);
  const readVersion = React.useRef(0);
  const nameFor = (id: string) => collaborators.find(person => person.id === id)?.name ??
    (id === viewerId ? "You" : id.startsWith("preview-guest:") ? "Guest " + id.slice(-4).toUpperCase() : "Collaborator");
  const refresh = React.useCallback(async () => {
    const version = editVersion.current;
    try {
      const result = await api.list();
      if (editVersion.current === version) setThreads(result);
    } catch {
      if (editVersion.current === version) setError("Couldn't load preview comments. Bump will retry.");
    }
  }, [api]);
  React.useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const openThread = async (id: string) => {
    const version = ++readVersion.current;
    setError("");
    onCancel();
    try {
      const current = await api.get(id);
      if (readVersion.current !== version) return;
      if (current?.route && current.route !== route) onNavigate?.(current.route);
      setThread(current);
    } catch {
      if (readVersion.current === version) setError("Couldn't open this comment.");
    }
  };
  const closeThread = () => {
    readVersion.current++;
    setThread(null);
  };
  const openInboxThread = React.useEffectEvent((id: string) => { void openThread(id); });
  React.useEffect(() => {
    if (initialThreadId && /^[a-f0-9-]{36}$/i.test(initialThreadId)) openInboxThread(initialThreadId);
  }, [initialThreadId]);
  const threadId = thread?.id;
  const threadSeen = thread?.updatedAt ?? thread?.createdAt;
  React.useEffect(() => {
    if (!threadId || !threadSeen) return;
    setSeen(current => current[threadId] === threadSeen ? current : { ...current, [threadId]: threadSeen });
  }, [threadId, threadSeen]);
  React.useEffect(() => {
    try { window.localStorage.setItem(readKey, JSON.stringify(seen)); } catch { /* Read markers are session-only. */ }
  }, [readKey, seen]);
  React.useEffect(() => {
    if (!threadId || draft) return;
    const timer = window.setInterval(() => {
      const version = readVersion.current;
      const edited = editVersion.current;
      if (document.hidden) return;
      void api.get(threadId).then(current => {
        if (readVersion.current === version && editVersion.current === edited) setThread(current);
      }).catch(() => {});
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [api, draft, threadId]);

  const visibleThreads = React.useMemo(
    () => threads.filter(item => item.route === route && (!item.resolved || showResolved || item.id === threadId)),
    [threads, route, showResolved, threadId],
  );
  React.useEffect(() => {
    const anchors = visibleThreads.map(({ id, anchor }) => ({ id, anchor }));
    send({ action: "pins", anchors: [...(draft ? [{ id: draft.id, anchor: draft.anchor }] : []), ...anchors].slice(0, 100) });
  }, [visibleThreads, draft, send]);
  React.useEffect(() => {
    if (threadId && thread?.route === route) send({ action: "reveal-pin", id: threadId });
  }, [route, send, thread?.route, threadId]);

  const mutate = async (action: () => Promise<void>) => {
    if (working) return false;
    setWorking(true);
    setError("");
    editVersion.current++;
    readVersion.current++;
    try {
      await action();
      await refresh();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The comment could not be saved.");
      return false;
    } finally {
      setWorking(false);
    }
  };

  const locate = (point?: PreviewPoint) => {
    const panelWidth = Math.min(290, width - 16);
    return { left: Math.max(8, Math.min(point ? point.x + 14 : width - panelWidth - 8, width - panelWidth - 8)),
      top: Math.max(8, Math.min(point ? point.y + 14 : 48, height - 250)),
      maxHeight: Math.max(135, height - 16) };
  };
  const shownThread = draft ? null : thread;
  const showPanelButton = placing || threads.length > 0;
  const unread = (item: PreviewComment) => seen[item.id] !== (item.updatedAt ?? item.createdAt);
  const query = search.trim().toLocaleLowerCase();
  const filteredThreads = threads.filter(item => (!item.resolved || showResolved) &&
    (!query || (item.text + " " + nameFor(item.authorId)).toLocaleLowerCase().includes(query)));
  if (sort === "oldest") filteredThreads.reverse();
  if (sort === "unread") filteredThreads.sort((a, b) => Number(unread(b)) - Number(unread(a)));
  return <div className="pointer-events-none absolute inset-0 z-[15]">
    {visibleThreads.map((item) => {
      const point = pins[item.id];
      if (!point || point.x < 0 || point.y < 0 || point.x > width || point.y > height) return null;
      const AuthorIcon = item.resolved ? CircleCheck : MessageCircle;
      return <button key={item.id} type="button" aria-label={"Comment by " + nameFor(item.authorId)} title={point.lost ? "The original element moved or was removed." : item.text}
        className={cn("pointer-events-auto absolute grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full rounded-bl-sm border-2 border-white bg-blue-600 text-white shadow-md focus-visible:ring-2 focus-visible:ring-blue-500",
          point.lost && "border-dashed bg-slate-600")}
        style={{ left: point.x, top: point.y }} onClick={() => void openThread(item.id)}>
        <AuthorIcon className="size-3.5" />
      </button>;
    })}
    {showPanelButton && <button type="button" aria-label={showAll ? "Hide all comments" : "Show all comments"} aria-expanded={showAll}
      onClick={() => { closeThread(); onCancel(); setShowAll(value => !value); }}
      className="pointer-events-auto absolute right-3 top-3 grid size-8 place-items-center rounded-full border border-line bg-surface-1 text-fg shadow-card hover:bg-surface-2">
      <MessageCircle className="size-4" />
      {threads.some(item => !item.resolved && unread(item)) && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border border-surface-1 bg-red-500" aria-label="Unread comments" />}
    </button>}
    {showAll && !draft && !shownThread && <section aria-label="Preview comments" className={cn(popover, "right-3 top-12 max-h-[calc(100%-100px)] overflow-auto")}>
      <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Comments</h3>
        <button type="button" className={iconButton} aria-label="Close comments" onClick={() => setShowAll(false)}><X /></button></div>
      <label className="mb-2 flex items-center gap-2 text-xs text-fg-muted"><input type="checkbox" checked={showResolved} onChange={e => setShowResolved(e.target.checked)} /> Show resolved</label>
      <div className="mb-2 flex gap-2 text-xs">
        <input type="search" aria-label="Search comments" placeholder="Search comments" value={search} onChange={e => setSearch(e.target.value)} className="min-w-0 flex-1 rounded-md border border-line bg-field p-1.5" />
        <select aria-label="Sort comments" value={sort} onChange={e => setSort(e.target.value)} className="rounded-md border border-line bg-field p-1">
          <option value="newest">Newest</option><option value="oldest">Oldest</option><option value="unread">Unread first</option>
        </select>
      </div>
      {!filteredThreads.length && <p className="py-2 text-sm text-fg-muted">{query ? "No matching comments." : "No comments yet."}</p>}
      {filteredThreads.map(item =>
        <button type="button" key={item.id} onClick={() => void openThread(item.id)} className="block w-full rounded-lg p-2 text-left hover:bg-surface-2">
          <span className="block text-xs font-semibold">{nameFor(item.authorId)}{item.resolved ? " · Resolved" : unread(item) ? " · Unread" : ""}</span>
          <span className="block truncate text-sm">{item.text}</span>
          <span className="block truncate text-xs text-fg-muted">{item.route}</span>
        </button>)}
    </section>}
    {draft && <section aria-label="New comment" className={cn(popover, "overflow-auto")} style={locate(pins[draft.id] ?? draft.point)}>
      <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Add a comment</h3>
        <button type="button" className={iconButton} aria-label="Cancel new comment" onClick={onCancel}><X /></button></div>
      <CommentComposer key={draft.id} label="Add a comment" actionLabel="Post comment" image={draft.image} disabled={working || draft.capturing === true} collaborators={collaborators} canMentionBump={Boolean(onSendToChat)}
        onSubmit={(text, image, _id, mentions) => mutate(async () => {
          const current = await api.add({ id: draft.id, route: draft.route, anchor: draft.anchor, text, image, mentions });
          setThread(current);
          onCancel();
          if (/(?:^|\s)@Bump\b/i.test(text)) onSendToChat?.(current);
        })} />
    </section>}
    {shownThread && <section aria-label="Comment thread" className={cn(popover, "overflow-auto")} style={locate(pins[shownThread.id])}>
      <div className="mb-2 flex items-center justify-between gap-1">
        {showAll && <button type="button" className={iconButton} aria-label="Back to all comments" onClick={closeThread}><ChevronLeft /></button>}
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{shownThread.resolved ? "Resolved thread" : "Comment thread"}</h3>
        {onSendToChat && <button type="button" className={iconButton} aria-label="Send thread to chat" title="Send thread to chat" onClick={() => onSendToChat(shownThread)}><Forward /></button>}
        {!guest && (canEdit || (canComment && shownThread.authorId === viewerId)) && <button type="button" className={iconButton} title={shownThread.resolved ? "Reopen thread" : "Resolve thread"} aria-label={shownThread.resolved ? "Reopen thread" : "Resolve thread"} disabled={working}
          onClick={() => void mutate(async () => setThread(await api.resolve(shownThread.id, !shownThread.resolved)))}><Check /></button>}
        <button type="button" className={iconButton} aria-label="Close thread" onClick={closeThread}><X /></button>
      </div>
      {shownThread.route !== route && <p className="mb-2 truncate text-xs text-fg-muted">{shownThread.route}</p>}
      {shownThread.image && <a href={shownThread.image} download="preview-comment.jpg" title="Download comment snapshot">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={shownThread.image} alt="Preview snapshot attached to this comment" className="mb-2 max-h-28 w-full rounded-md border border-line object-cover object-top" />
      </a>}
      {[shownThread, ...(shownThread.replies || [])].map(message => <ThreadMessage key={message.id} message={message}
        author={nameFor(message.authorId)} viewerId={viewerId} working={working} canComment={canComment} canModerate={canModerate}
        onChange={input => mutate(async () => setThread(await api.updateMessage(shownThread.id, message.id, input)))} />)}
      {canComment && !shownThread.resolved && <CommentComposer key={shownThread.id} label="Reply" actionLabel="Post reply" disabled={working} collaborators={collaborators} canMentionBump={Boolean(onSendToChat)}
        onSubmit={(text, _image, id, mentions) => mutate(async () => {
          const current = await api.reply(shownThread.id, id, text, mentions);
          setThread(current);
          if (/(?:^|\s)@Bump\b/i.test(text)) onSendToChat?.(current);
        })} />}
    </section>}
    {error && <div role="alert" className="pointer-events-auto absolute bottom-16 left-2 right-2 mx-auto flex max-w-sm items-center gap-2 rounded-md border border-line bg-surface-1 px-3 py-2 text-xs text-danger-text shadow-overlay">
      <span className="flex-1">{error}</span><button className={iconButton} type="button" aria-label="Dismiss error" onClick={() => setError("")}><X /></button>
    </div>}
  </div>;
}

function ThreadMessage({ message, author, viewerId, working, canComment, canModerate, onChange }: {
  message: PreviewCommentMessage;
  author: string;
  viewerId: string;
  working: boolean;
  canComment: boolean;
  canModerate: boolean;
  onChange: (input: PreviewCommentUpdate) => Promise<boolean>;
}) {
  const [editing, setEditing] = React.useState<string>();
  const [confirming, setConfirming] = React.useState(false);
  const [emojiOpen, setEmojiOpen] = React.useState(false);
  const owner = message.authorId === viewerId;
  return <article className="border-b border-line py-2 last:border-0">
    <div className="flex flex-wrap items-center gap-x-2">
      <span className="text-xs font-semibold">{author}</span>
      <time dateTime={message.createdAt} className="text-[10px] text-fg-muted">
        {new Date(message.createdAt).toLocaleDateString()}{message.editedAt && " · Edited"}
      </time>
      {canComment && !message.deleted && <div className="ml-auto flex">
        {owner && <button type="button" className={iconButton} aria-label="Edit comment" disabled={working} onClick={() => setEditing(message.text)}><Pencil /></button>}
        {(owner || canModerate) && <button type="button" className={iconButton} aria-label="Delete comment" disabled={working} onClick={() => setConfirming(value => !value)}><Trash2 /></button>}
        <button type="button" className={iconButton} aria-label="React to comment" disabled={working} aria-expanded={emojiOpen} onClick={() => setEmojiOpen(value => !value)}><Smile /></button>
      </div>}
    </div>
    {editing !== undefined ? <form className="mt-1" onSubmit={event => {
      event.preventDefault();
      if (!editing.trim() || working) return;
      void onChange({ type: "edit", text: editing.trim() }).then(saved => { if (saved) setEditing(undefined); });
    }}>
      <textarea aria-label="Edit comment text" maxLength={2500} rows={2} value={editing} onChange={event => setEditing(event.target.value)}
        className="w-full rounded-md border border-line bg-field p-2 text-sm" />
      <div className="flex gap-2 text-xs">
        <button type="submit" disabled={working || !editing.trim()} className="font-semibold text-brand-text">Save</button>
        <button type="button" disabled={working} onClick={() => setEditing(undefined)}>Cancel</button>
      </div>
    </form> : <p className={cn("mt-0.5 whitespace-pre-wrap break-words text-sm", message.deleted && "italic text-fg-muted")}>{message.text}</p>}
    {confirming && !message.deleted && <div className="mt-1 flex items-center gap-2 text-xs">
      <span>Delete this comment?</span>
      <button type="button" disabled={working} className="font-semibold text-danger-text" onClick={() => void onChange({ type: "delete" }).then(saved => { if (saved) setConfirming(false); })}>Delete</button>
      <button type="button" onClick={() => setConfirming(false)}>Cancel</button>
    </div>}
    {!message.deleted && <div className="mt-1 flex flex-wrap gap-0.5">
      {previewReactions.map(emoji => {
        const reactions = (message.reactions ?? []).filter(reaction => reaction.emoji === emoji);
        if (!emojiOpen && !reactions.length) return null;
        const reacted = reactions.some(reaction => reaction.authorId === viewerId);
        return <button key={emoji} type="button" aria-label={"React with " + emoji} aria-pressed={reacted} disabled={!canComment || working}
          className={cn("rounded-full border border-line px-1.5 py-0.5 text-xs hover:bg-surface-2", reacted && "border-brand bg-brand/10")}
          onClick={() => void onChange({ type: "react", emoji, active: !reacted }).then(saved => { if (saved) setEmojiOpen(false); })}>
          {emoji}{reactions.length ? " " + reactions.length : ""}
        </button>;
      })}
    </div>}
  </article>;
}

function CommentComposer({ label, actionLabel, image, disabled, collaborators, canMentionBump, onSubmit }: {
  label: string;
  actionLabel: string;
  image?: string;
  disabled: boolean;
  collaborators: PreviewCollaborator[];
  canMentionBump: boolean;
  onSubmit: (text: string, image: string | undefined, id: string, mentions: string[]) => Promise<boolean>;
}) {
  const [text, setText] = React.useState("");
  const [drawing, setDrawing] = React.useState<string>();
  const [annotate, setAnnotate] = React.useState(false);
  const [menu, setMenu] = React.useState<"mention" | "emoji" | null>(null);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const id = React.useRef("");
  const snapshot = drawing ?? image;
  const insert = (value: string) => {
    const start = input.current?.selectionStart ?? text.length;
    const end = input.current?.selectionEnd ?? text.length;
    setText((text.slice(0, start) + value + text.slice(end)).slice(0, 2500));
    setMenu(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start + value.length, start + value.length);
    });
  };
  return <form className="mt-2" onSubmit={e => {
    e.preventDefault();
    if (!text.trim() || disabled) return;
    id.current ||= crypto.randomUUID();
    const mentions = collaborators.filter(person => text.includes("@" + person.name)).map(person => person.id);
    void onSubmit(text.trim(), snapshot, id.current, mentions).then(saved => {
      if (!saved) return;
      id.current = "";
      setText("");
    }).catch(() => {});
  }}>
    {snapshot && <button type="button" aria-label="Open image to draw annotations" className="group relative mb-2 block w-full overflow-hidden rounded-md border border-line" onClick={() => setAnnotate(true)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={snapshot} alt="Snapshot of the preview" className="max-h-24 w-full object-cover object-top" />
      <span className="absolute bottom-1 right-1 rounded-md bg-surface-1 p-1.5 text-fg opacity-80 group-hover:opacity-100"><Pencil className="size-3" /></span>
    </button>}
    {snapshot && annotate && <SnapshotEditor image={snapshot} onClose={() => setAnnotate(false)} onSave={(result) => { setDrawing(result); setAnnotate(false); }} />}
    <textarea ref={input} autoFocus={label === "Add a comment"} aria-label={label} placeholder={label + "…"} rows={2} maxLength={2500}
      className="w-full resize-y rounded-md border border-line bg-field p-2 text-sm text-fg outline-none focus:border-brand"
      value={text} onChange={e => setText(e.target.value)} />
    <div className="relative mt-1 flex items-center gap-1">
      <button type="button" className={iconButton} aria-label="Mention someone" aria-expanded={menu === "mention"} onClick={() => setMenu(menu === "mention" ? null : "mention")}><AtSign /></button>
      <button type="button" className={iconButton} aria-label="Add emoji" aria-expanded={menu === "emoji"} onClick={() => setMenu(menu === "emoji" ? null : "emoji")}><Smile /></button>
      <button type="submit" className="ml-auto grid size-7 place-items-center rounded-full bg-blue-600 text-white disabled:opacity-40" aria-label={actionLabel} title={actionLabel} disabled={!text.trim() || disabled}><Send className="size-3.5" /></button>
      {menu && <div className="absolute bottom-full left-0 mb-1 max-h-36 max-w-full overflow-auto rounded-md border border-line bg-surface-1 p-1 shadow-overlay">
        {menu === "emoji" ? previewReactions.map(emoji =>
          <button key={emoji} type="button" className="rounded p-1 hover:bg-surface-2" onClick={() => insert(emoji)}>{emoji}</button>) :
          <>
            {canMentionBump && <button type="button" className="block w-full rounded p-1.5 text-left text-xs hover:bg-surface-2" onClick={() => insert("@Bump ")}>Bump</button>}
            {collaborators.map(person => <button key={person.id} type="button" className="block w-full rounded p-1.5 text-left text-xs hover:bg-surface-2" onClick={() => insert("@" + person.name + " ")}>{person.name}</button>)}
            {!canMentionBump && !collaborators.length && <p className="p-1.5 text-xs text-fg-muted">No collaborators to mention.</p>}
          </>}
      </div>}
    </div>
  </form>;
}

function SnapshotEditor({ image, onClose, onSave }: { image: string; onClose: () => void; onSave: (image: string) => void }) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const background = React.useRef<HTMLImageElement | null>(null);
  const strokes = React.useRef<PreviewPoint[][]>([]);
  const redo = React.useRef<PreviewPoint[][]>([]);
  const current = React.useRef<PreviewPoint[] | null>(null);
  const [history, setHistory] = React.useState({ undo: false, redo: false });
  const [error, setError] = React.useState("");
  const render = React.useCallback(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!context || !background.current) return;
    context.drawImage(background.current, 0, 0);
    context.strokeStyle = "#3575ff";
    context.lineCap = context.lineJoin = "round";
    context.lineWidth = 4;
    for (const points of [...strokes.current, ...(current.current ? [current.current] : [])]) {
      context.beginPath();
      context.moveTo(points[0].x, points[0].y);
      if (points.length === 1) context.lineTo(points[0].x + 0.1, points[0].y);
      for (const point of points.slice(1)) context.lineTo(point.x, point.y);
      context.stroke();
    }
    setHistory({ undo: strokes.current.length > 0, redo: redo.current.length > 0 });
  }, []);
  React.useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      background.current = img;
      render();
    };
    img.src = image;
    return () => { img.onload = null; };
  }, [image, render]);
  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader><DialogTitle>Annotate comment image</DialogTitle><DialogDescription>Draw on the snapshot to show where your feedback applies.</DialogDescription></DialogHeader>
      <canvas ref={canvasRef} aria-label="Comment annotation canvas" className="mx-auto block h-auto max-h-[55vh] max-w-full touch-none rounded-md"
        onPointerDown={event => { if (event.button !== 0 || current.current) return; event.currentTarget.setPointerCapture(event.pointerId); current.current = [point(event)]; render(); }}
        onPointerMove={event => { if (current.current && event.currentTarget.hasPointerCapture(event.pointerId)) { current.current.push(point(event)); render(); } }}
        onPointerUp={event => { if (current.current && event.currentTarget.hasPointerCapture(event.pointerId)) { current.current.push(point(event)); strokes.current.push(current.current); redo.current = []; current.current = null; render(); } }}
        onPointerCancel={() => { current.current = null; render(); }} />
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex items-center gap-2">
        <button type="button" className={iconButton} aria-label="Undo annotation" disabled={!history.undo} onClick={() => { const stroke = strokes.current.pop(); if (stroke) redo.current.push(stroke); render(); }}><Undo2 /></button>
        <button type="button" className={iconButton} aria-label="Redo annotation" disabled={!history.redo} onClick={() => { const stroke = redo.current.pop(); if (stroke) strokes.current.push(stroke); render(); }}><Redo2 /></button>
        <button type="button" className="text-xs text-fg-muted" onClick={() => { strokes.current = []; redo.current = []; render(); }}>Clear</button>
        <button type="button" className="ml-auto rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white" onClick={() => {
          const result = previewImage(canvasRef.current?.toDataURL("image/jpeg", 0.65));
          if (result) onSave(result);
          else setError("This image is too large to attach.");
        }}>Apply</button>
      </div>
    </DialogContent>
  </Dialog>;
}

