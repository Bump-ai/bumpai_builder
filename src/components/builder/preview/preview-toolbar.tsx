"use client";

import * as React from "react";
import { ArrowUp, Check, ChevronDown, Ellipsis, MessageCircle, Pencil, Redo2, Type, Undo2, X } from "lucide-react";
import { SelectElementIcon } from "./select-element-icon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { savePreviewText, type PreviewCommentsApi } from "@/lib/api/preview-interactions";
import { emptyPreviewContext, parsePreviewAnchor, parsePreviewElement, previewImage, previewPageKey, type PreviewContext, type PreviewDrawing, type PreviewInteractionMode, type PreviewPoint, type PreviewTextDraft } from "@/lib/builder/preview-interactions";
import { PreviewComments, type CommentDraft, type PreviewCollaborator } from "./preview-comments";
import { usePreviewInteractions } from "./use-preview-interactions";

const tools = [
  { mode: "select", label: "Select elements", key: "s", icon: SelectElementIcon },
  { mode: "text", label: "Edit text inline", key: "t", icon: Type },
  { mode: "draw", label: "Draw annotation", key: "d", icon: Pencil },
  { mode: "comment", label: "Add a comment", key: "c", icon: MessageCircle },
] as const;

type ToolbarSettings = { display: "dock" | "minimize" | "hide"; theme: "auto" | "light" | "dark"; shortcuts: boolean; position?: PreviewPoint };
const defaults: ToolbarSettings = { display: "dock", theme: "auto", shortcuts: true };
const settingsKey = "bump:preview-toolbar";
const readSettings = (key: string): ToolbarSettings => {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) || "{}");
    return {
      display: ["dock", "minimize", "hide"].includes(value.display) ? value.display : defaults.display,
      theme: ["auto", "light", "dark"].includes(value.theme) ? value.theme : defaults.theme,
      shortcuts: typeof value.shortcuts === "boolean" ? value.shortcuts : defaults.shortcuts,
      position: number(value.position?.x) && number(value.position?.y) ? value.position : undefined,
    };
  } catch { return defaults; }
};

export interface PreviewToolsProps {
  projectId: string;
  mock: boolean;
  viewerId: string;
  canEdit: boolean;
  canComment?: boolean;
  canModerate: boolean;
  canSave: boolean;
  queueText?: (drafts: PreviewTextDraft[]) => boolean;
  onTextSaving?: (saving: boolean) => void;
  guest?: boolean;
  commentsApi?: PreviewCommentsApi;
  initialThreadId?: string;
  active: boolean;
  collaborators: PreviewCollaborator[];
  context: PreviewContext;
  onContext: React.Dispatch<React.SetStateAction<PreviewContext>>;
  onAskBump: () => void;
  compactChat?: boolean;
  onWake: () => boolean;
}

const button = "grid size-8 shrink-0 place-items-center rounded-full outline-none transition-colors hover:bg-black/[0.07] focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-35 [&>svg]:size-4 [&>svg]:stroke-[1.5]";
const mini = "grid size-7 shrink-0 place-items-center rounded-full outline-none hover:bg-black/[0.07] focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-35 [&>svg]:size-3.5";
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const drawData = (data: Record<string, unknown>): PreviewDrawing | null => {
  const count = data.count;
  const redo = data.redo;
  if (!number(count) || !number(redo) || count < 0 || count > 60 || redo < 0 || redo > 60) return null;
  const rect = data.rect as PreviewDrawing["rect"];
  return {
    count, redo, image: previewImage(data.image) ?? null, pending: data.pending === true,
    targets: Array.isArray(data.targets) ? data.targets.slice(0, 8).flatMap(value => {
      const element = parsePreviewElement(value);
      return element ? [element] : [];
    }) : [],
    rect: rect && number(rect.left) && number(rect.top) && number(rect.right) && number(rect.bottom) ?
      { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } : undefined,
  };
};

export function PreviewToolbar({ frame, route, onNavigate, projectId, mock, viewerId, canEdit, canComment = canEdit, canModerate, canSave, active,
  guest, commentsApi, initialThreadId, queueText, onTextSaving, collaborators, context, onContext, onAskBump, compactChat, onWake,
}: PreviewToolsProps & { frame: HTMLIFrameElement | null; route: string; onNavigate?: (route: string) => void }) {
  const [mode, setMode] = React.useState<PreviewInteractionMode | null>(null);
  const preferenceKey = settingsKey + ":" + projectId;
  const [settings, setSettings] = React.useState(() => readSettings(preferenceKey));
  const [optionsOpen, setOptionsOpen] = React.useState(false);
  const [dragPosition, setDragPosition] = React.useState<PreviewPoint>();
  const drag = React.useRef<{ id: number; x: number; y: number; offsetX: number; offsetY: number; position?: PreviewPoint } | null>(null);
  const dragged = React.useRef(false);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  const [comment, setComment] = React.useState<CommentDraft | null>(null);
  const [pins, setPins] = React.useState<Record<string, PreviewPoint & { lost?: boolean }>>({});
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [drawUndo, setDrawUndo] = React.useState(0);
  const savingRef = React.useRef(false);
  const editVersion = React.useRef(0);
  const surface = React.useRef<HTMLDivElement>(null);
  const page = previewPageKey(route);
  const editCount = context.textEdits?.length ?? 0;

  const configure = (change: Partial<ToolbarSettings>) => {
    const next = { ...settings, ...change };
    setSettings(next);
    try { window.localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Preference is session-only. */ }
  };
  const cancelComment = React.useCallback(() => setComment(null), []);
  const clear = React.useCallback(() => onContext(emptyPreviewContext), [onContext]);
  const exit = React.useCallback(() => {
    editVersion.current++;
    setMode(null);
    setComment(null);
    setSaveError("");
    setDrawUndo(0);
    clear();
  }, [clear]);
  function activate(next: PreviewInteractionMode) {
    if (!(next === "comment" ? canComment : canEdit) || !active || savingRef.current) return;
    if (next !== mode && (comment || editCount || context.drawing?.count)) return;
    if (mode === next) { exit(); return; }
    exit();
    setStatus("");
    setMode(next);
  }

  async function saveText() {
    const drafts = context.textEdits;
    if (!drafts?.length || savingRef.current || !canEdit) return;
    if (queueText) {
      if (!queueText(drafts)) { setSaveError("The edit queue is full."); return; }
      exit();
      setStatus(drafts.length === 1 ? "Text change queued." : "Text changes queued.");
      return;
    }
    if (!mock && !canSave) {
      const waking = onWake();
      setSaveError(waking ? "Starting the live preview. Save again when it connects." : "The live preview must be ready before saving.");
      return;
    }
    const version = editVersion.current;
    savingRef.current = true;
    onTextSaving?.(true);
    send({ action: "text-saving", saving: true });
    setSaving(true);
    setSaveError("");
    try {
      const saved = mock ? { durable: true, applied: drafts.map((_, index) => ({ index })), error: undefined } : await savePreviewText(projectId, drafts);
      if (version !== editVersion.current) return;
      const applied = new Set(saved.applied.map(({ index }) => drafts[index]?.element.selector));
      send({ action: "accept-text", selectors: [...applied] });
      if (applied.size === drafts.length) exit();
      else onContext(current => ({ ...current, elements: current.elements.filter(el => !applied.has(el.selector)),
        textEdits: current.textEdits?.filter(edit => !applied.has(edit.element.selector)) }));
      if (saved.error) setSaveError(saved.error);
      else setStatus(saved.durable ? "Text changes saved." : "Text updated in the live preview. Checkpoint sync is pending.");
    } catch (reason) {
      if (version === editVersion.current) setSaveError(reason instanceof Error ? reason.message : "The text could not be saved.");
    } finally {
      savingRef.current = false;
      onTextSaving?.(false);
      send({ action: "text-saving", saving: false });
      setSaving(false);
    }
  }

  const { connection, send } = usePreviewInteractions(active ? frame : null, data => {
    if (data.type === "exit") { exit(); return; }
    if (data.type === "route") { exit(); return; }
    if ((!canEdit && !canComment) || !active) return;
    if (data.type === "shortcut" && settings.shortcuts) {
      const tool = tools.find(item => item.mode === data.mode);
      if (tool) {
        configure({ display: "dock" });
        activate(tool.mode);
      }
    }
    if (data.type === "select" && mode === "select") {
      const element = parsePreviewElement(data.element);
      if (element) onContext(current => ({
        elements: data.add === true ? current.elements.some(item => item.selector === element.selector) ?
          current.elements.filter(item => item.selector !== element.selector) : [...current.elements, element].slice(-12) : [element],
        drawing: null,
      }));
    }
    if (data.type === "text-draft" && mode === "text" && !savingRef.current) {
      const value = data.draft as Partial<PreviewTextDraft> | null;
      const element = parsePreviewElement(value?.element);
      const { before, after } = value ?? {};
      if (!element || typeof before !== "string" || typeof after !== "string" || before.length > 1500 || after.length > 1500) return;
      const existing = context.textEdits?.some(edit => edit.element.selector === element.selector);
      if (!existing && editCount >= 10) { setSaveError("You can stage up to 10 text changes."); return; }
      setSaveError("");
      onContext(current => {
        const same = (item: PreviewTextDraft) => item.element.selector === element.selector;
        const textEdits = (current.textEdits ?? []).filter(edit => !same(edit));
        if (before !== after) textEdits.push({ element, before, after });
        const elements = current.elements.filter(item => item.selector !== element.selector);
        return { elements: [...elements, element], drawing: null, textEdits };
      });
    }
    if (data.type === "drawing" && mode === "draw") {
      const drawing = drawData(data);
      if (!drawing) return;
      setDrawUndo(drawing.redo);
      onContext({ elements: [], drawing: drawing.count || drawing.redo ? drawing : null });
    }
    if (data.type === "draw-key" && mode === "draw" && (data.command === "undo" || data.command === "redo")) drawCommand(data.command);
    if (data.type === "comment" && mode === "comment") {
      const anchor = parsePreviewAnchor(data.anchor);
      if (anchor && typeof data.id === "string" && /^[\w-]{36}$/.test(data.id) && number(data.x) && number(data.y)) {
        if (!comment) setComment({ id: data.id, anchor, route: page, point: { x: data.x, y: data.y }, capturing: true });
      }
    }
    if (data.type === "comment-image" && mode === "comment") {
      const image = previewImage(data.image);
      setComment(current => current && current.id === data.id ? { ...current, image, capturing: false } : current);
    }
    if (data.type === "pins" && Array.isArray(data.positions)) {
      const next = Object.fromEntries(data.positions.slice(0, 100).flatMap(value =>
        typeof value?.id === "string" && number(value.x) && number(value.y) ? [[value.id, { x: value.x, y: value.y, lost: value.lost === true }]] : []));
      setPins(current => {
        const keys = Object.keys(next);
        return keys.length === Object.keys(current).length && keys.every(id =>
          current[id]?.x === next[id].x && current[id]?.y === next[id].y && current[id]?.lost === next[id].lost) ? current : next;
      });
    }
  });

  function drawCommand(command: "undo" | "redo" | "clear") {
    send({ action: "draw", command });
  }
  function askForTextEdit() {
    if (!context.textEdits?.length) return;
    send({ action: "cancel-text" });
    setSaveError("");
    onContext(current => ({ ...current, elements: current.textEdits?.map(edit => edit.element) ?? [], route: page }));
    onAskBump();
  }

  React.useLayoutEffect(() => {
    if (connection) send({ action: "mode", mode: (mode === "comment" ? canComment : canEdit) ? mode : null,
      shortcuts: settings.shortcuts ? (canEdit ? ["select", "text", "draw", "comment"] : canComment ? ["comment"] : []) : [] });
  }, [canComment, canEdit, connection, mode, send, settings.shortcuts]);
  React.useEffect(() => {
    if (connection) send({ action: "selection", selectors: context.elements.map(element => element.selector) });
  }, [connection, context.elements, send]);
  React.useLayoutEffect(() => {
    if (connection) send({ action: "text-edits", edits: context.textEdits ?? [] });
  }, [connection, context.textEdits, send]);
  React.useEffect(() => {
    if (connection && mode === "draw" && !context.drawing) send({ action: "draw", command: "clear" });
  }, [connection, context.drawing, mode, send]);
  React.useEffect(() => {
    exit();
  }, [page, exit]);
  React.useEffect(() => {
    if (!active || (mode === "comment" ? !canComment : !canEdit && !canComment)) exit();
  }, [active, canComment, canEdit, exit, mode]);
  React.useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  React.useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 5000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const shortcut = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && mode && !savingRef.current && !event.defaultPrevented) {
      if (comment) setComment(null);
      else exit();
      return;
    }
    if (!settings.shortcuts) return;
    if (mode === "draw" && (event.ctrlKey || event.metaKey) && ["y", "z"].includes(event.key.toLowerCase()) &&
      !(event.target instanceof Element && event.target.closest("input,textarea,[contenteditable]"))) {
      event.preventDefault();
      drawCommand(event.key.toLowerCase() === "y" || event.shiftKey ? "redo" : "undo");
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat ||
      (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable]"))) return;
    const tool = tools.find(item => item.key === event.key.toLowerCase());
    if (!tool || !(tool.mode === "comment" ? canComment : canEdit)) return;
    event.preventDefault();
    configure({ display: "dock" });
    activate(tool.mode);
  });
  React.useEffect(() => {
    if (!active || !connection || (!canEdit && !canComment)) return;
    const keydown = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, canComment, canEdit, connection]);

  const dark = settings.theme === "dark" || (settings.theme === "auto" && connection?.dark);
  const ink = dark ? "text-[#f7f6f2] [&_button:hover]:bg-white/10" : "text-[#252525]";
  const color = cn(ink, dark ? "border-white/15 bg-[#222222]/95" : "border-[#e5e2d9] bg-[#fdfcfa]/95");
  const pill = cn("pointer-events-auto flex h-10 max-w-full items-center gap-1 whitespace-nowrap rounded-full p-1 text-xs shadow-sm ring-1 backdrop-blur-md",
    color, dark ? "ring-white/15" : "ring-black/10");
  const editBar = mode === "draw" || (mode === "select" && context.elements.length > 0) || (mode === "text" && editCount > 0) || (mode === "comment" && comment);
  const position = dragPosition ?? settings.position;
  const floating = settings.display === "dock" && position && size.width > 0;
  const expandLeft = Boolean(floating && position.x * size.width > size.width - 150);
  const selectedTool = tools.find(tool => tool.mode === mode);
  const ActiveIcon = selectedTool?.icon ?? X;
  return <div ref={surface} className="pointer-events-none absolute inset-0 z-[12]">
    {active && connection && <PreviewComments key={projectId} projectId={projectId} mock={mock} viewerId={viewerId} canEdit={canEdit} canComment={canComment}
      guest={guest} commentsApi={commentsApi} initialThreadId={initialThreadId}
      canModerate={canModerate} collaborators={collaborators} route={page} draft={comment} onCancel={cancelComment}
      onNavigate={onNavigate} send={send} pins={pins} width={size.width} height={size.height} placing={mode === "comment"}
      onSendToChat={canEdit ? thread => {
        setMode(null);
        setComment(null);
        onContext({ elements: [], drawing: null, commentThread: thread });
        onAskBump();
      } : undefined} />}
    {active && connection && (canEdit || canComment) && <div
      className={cn("absolute z-[14] flex justify-center", floating ? "-translate-x-1/2 -translate-y-1/2" :
        settings.display === "hide" ? "right-3 top-13" : compactChat && !editBar ? "left-3 bottom-2" : "inset-x-2 bottom-2")}
      style={floating ? { left: Math.max(84, Math.min(size.width - 84, position.x * size.width)), top: Math.max(30, Math.min(size.height - 29, position.y * size.height)) } : undefined}>
      <div className="group/dock relative flex max-w-full touch-none justify-center"
        onPointerDown={event => {
          if (settings.display !== "dock" || editBar || event.button !== 0 || !(event.target instanceof Element) ||
            !event.currentTarget.contains(event.target) || event.target.closest("[data-preview-toolbar-actions]")) return;
          const rect = event.currentTarget.getBoundingClientRect();
          dragged.current = false;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, offsetX: rect.left + rect.width / 2 - event.clientX, offsetY: rect.top + rect.height / 2 - event.clientY };
          event.target.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const gesture = drag.current;
          const bounds = surface.current?.getBoundingClientRect();
          if (!gesture || gesture.id !== event.pointerId || !bounds?.width || !bounds.height ||
            (!dragged.current && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 7)) return;
          dragged.current = true;
          const x = (event.clientX + gesture.offsetX - bounds.left) / bounds.width;
          const y = (event.clientY + gesture.offsetY - bounds.top) / bounds.height;
          gesture.position = { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
          setDragPosition(gesture.position);
        }}
        onPointerUp={event => {
          if (drag.current?.id !== event.pointerId) return;
          const next = drag.current.position;
          drag.current = null;
          setDragPosition(undefined);
          if (!next) return;
          const nearBottom = next.y > 0.9;
          const x = next.x < 0.14 ? 0 : next.x > 0.86 ? 1 : next.x;
          const y = next.y < 0.12 ? 0 : nearBottom ? 1 : next.y;
          configure({ position: nearBottom && Math.abs(next.x - 0.5) < 0.13 ? undefined : { x, y } });
        }}
        onPointerCancel={() => { drag.current = null; setDragPosition(undefined); }}
        onClickCapture={event => {
          if (dragged.current && event.detail > 0) { event.preventDefault(); event.stopPropagation(); dragged.current = false; }
        }}>
        {editBar ? <div className={pill} role="toolbar" aria-label="Preview interactions">
          <button type="button" aria-label="Exit visual editor" title="Exit visual editor" className={cn(button, "bg-blue-600 text-white hover:bg-blue-700")} disabled={saving} onClick={exit}><ActiveIcon /></button>
          {mode === "draw" ? <>
            <span className="px-1.5 font-semibold">Annotation</span>
            <button type="button" aria-label="Undo" title="Undo" className={mini} disabled={!context.drawing?.count} onClick={() => drawCommand("undo")}><Undo2 /></button>
            <button type="button" aria-label="Redo" title="Redo" className={mini} disabled={!drawUndo} onClick={() => drawCommand("redo")}><Redo2 /></button>
            <button type="button" className="rounded-full px-2 py-1 font-medium hover:bg-black/5 disabled:opacity-35" disabled={!context.drawing?.count && !drawUndo} onClick={() => drawCommand("clear")}>Clear</button>
          </> : mode === "select" ? <>
            <span className="px-1.5 font-semibold">{context.elements.length} {context.elements.length === 1 ? "selection" : "selections"}</span>
            <button type="button" className="rounded-full px-2 py-1 font-medium hover:bg-black/5" onClick={clear}>Clear</button>
          </> : mode === "comment" ? <>
            <span className="px-1.5 font-semibold">New comment</span>
            <button type="button" className="rounded-full px-2 py-1 font-medium hover:bg-black/5" onClick={cancelComment}>Cancel</button>
          </> : <>
            <span className="px-1 font-semibold" aria-live="polite">{editCount} {editCount === 1 ? "text change" : "text changes"}</span>
            <button type="button" className="rounded-full px-2 py-1 font-medium hover:bg-black/5" disabled={saving} onClick={exit}>Clear</button>
            <button type="button" className="flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-1.5 font-semibold text-white disabled:opacity-40" disabled={saving} onClick={() => void saveText()}>
              <ArrowUp className="size-3.5" />{saving ? "Sending…" : "Send"}
            </button>
          </>}
        </div> : settings.display === "dock" || mode ? <div className={cn("pointer-events-auto relative isolate flex h-10 items-center gap-1 px-1", ink)} role="toolbar" aria-label="Preview interactions">
          <div aria-hidden="true" className={cn(pill, "pointer-events-none absolute inset-0 -z-10 max-w-none motion-safe:transition-[left,right]",
            expandLeft ? "group-focus-within/dock:-left-[73px] group-hover/dock:-left-[73px]" : "group-focus-within/dock:-right-[73px] group-hover/dock:-right-[73px]",
            optionsOpen && (expandLeft ? "-left-[73px]" : "-right-[73px]"))} />
          {compactChat && canEdit && !floating && <button type="button" onClick={onAskBump} className="hidden min-w-24 border-r border-current/15 px-2 py-1 text-left opacity-80 lg:block">Ask Bump…</button>}
          {tools.filter(tool => tool.mode === "comment" ? canComment : canEdit).map(({ mode: value, label, icon: Icon, key }) =>
            <Tooltip key={value} label={label + (settings.shortcuts ? " · " + key.toUpperCase() : "")}>
              <button type="button" aria-label={label} aria-pressed={mode === value} className={cn(button, mode === value && "bg-blue-600 text-white hover:bg-blue-700")} onClick={() => activate(value)}>
                <Icon />
              </button>
            </Tooltip>)}
          <div data-preview-toolbar-actions className={cn("absolute inset-y-1 flex w-[73px] items-center gap-px motion-safe:transition-opacity",
            optionsOpen ? "visible opacity-100" : "invisible opacity-0 group-focus-within/dock:visible group-focus-within/dock:opacity-100 group-hover/dock:visible group-hover/dock:opacity-100",
            expandLeft ? "right-full flex-row-reverse border-r border-current/15 pr-1" : "left-full border-l border-current/15 pl-1")}>
            <DropdownMenu modal={false} open={optionsOpen} onOpenChange={setOptionsOpen}>
              <DropdownMenuTrigger asChild><button className={button} type="button" aria-label="Toolbar options" title="Toolbar options"><Ellipsis /></button></DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="center" className="min-w-44">
                <DropdownMenuRadioGroup value={settings.display} onValueChange={value => { exit(); configure({ display: value as ToolbarSettings["display"], ...(value === "dock" ? { position: undefined } : {}) }); }}>
                  <DropdownMenuRadioItem value="dock">Dock</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="minimize">Minimize</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="hide">Hide</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Theme</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={settings.theme} onValueChange={value => configure({ theme: value as ToolbarSettings["theme"] })}>
                  <DropdownMenuRadioItem value="auto">Auto</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => configure({ shortcuts: !settings.shortcuts })}>
                  {settings.shortcuts ? <Check className="size-4" /> : <span className="size-4" />} Keyboard shortcuts
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <button type="button" className={button} aria-label="Minimize toolbar" title="Minimize toolbar" onClick={() => { exit(); configure({ display: "minimize" }); }}><ChevronDown /></button>
          </div>
        </div> : <button type="button" title="Show preview toolbar" aria-label="Show preview toolbar" className={cn(pill, "h-8 px-2.5")} onClick={() => configure({ display: "dock" })}>
          <SelectElementIcon className="size-4" />
        </button>}
      </div>
      {(saveError || status) && <div className={cn(color, "pointer-events-auto absolute bottom-full mb-1 w-max max-w-full rounded-lg border px-3 py-2 text-xs shadow-sm")} role={saveError ? "alert" : "status"}>
        {saveError || status}
        {saveError && editCount > 0 && <button type="button" className="ml-2 font-semibold underline" onClick={askForTextEdit}>Ask Bump</button>}
      </div>}
    </div>}
  </div>;
}

