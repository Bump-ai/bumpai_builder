"use client";

import * as React from "react";
import { PanelRightOpen } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type WorkspaceCollapse = "none" | "chat" | "preview";

const STORAGE_KEY = "bump_builder_split_v2";
const DEFAULT = 400;
/** Chat's comfortable minimum — the divider "stops" here before collapsing. */
const CHAT_MIN = 320;
/** Preview/Code's comfortable minimum — dragging past it collapses the chat's counterpart. */
const PREVIEW_MIN = 480;
/**
 * How far past a comfortable minimum the user must keep dragging before the
 * panel commits to a collapse. A generous zone makes the minimum feel like a
 * deliberate "resting point" before collapse rather than an instant one.
 */
const COLLAPSE_BUFFER = 135;
/**
 * In the buffer zone the pane keeps following the cursor but dampened (a rubber
 * band) — so it never feels frozen, just resistant, as it builds toward collapse.
 */
const RESIST = 0.34;
/**
 * How close to the workspace edge a drag that STARTED collapsed must return
 * before the pane commits to staying collapsed. Small on purpose: expanding is a
 * recovery, and recovery should never be resisted.
 */
const EDGE = 10;
// A one-pixel divider with a larger transparent pointer target.
const RAIL = 1;
const defaultWidth = (available: number) => clamp(available * 0.283, CHAT_MIN, 480);

/**
 * IDE-style split workspace for the Builder. The divider is cursor-locked and
 * moves fluidly between four states: normal resize → reach a comfortable
 * minimum (holds) → continue into a full collapse → restore on drag-back. Either
 * pane can collapse off-screen and is always recoverable via the divider or an
 * expand control. Built entirely from my_app tokens; the mobile layout falls
 * back to the documented Chat/Preview tabs.
 */
export function ResizableWorkspace({
  left,
  right,
  collapsed,
  onCollapsedChange,
  mobileTab,
  shellRef,
}: {
  left: React.ReactNode;
  right: React.ReactNode;
  collapsed: WorkspaceCollapse;
  onCollapsedChange: (c: WorkspaceCollapse) => void;
  mobileTab: "chat" | "preview";
  /** The builder shell. The chat width is published onto it as `--chat-w` so the
   *  header's chat segment can track the divider. */
  shellRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const separatorRef = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(DEFAULT);
  const preferredWidth = React.useRef<number | null>(null);
  const [restored, setRestored] = React.useState(false);
  const [desktop, setDesktop] = React.useState(false);
  const [containerW, setContainerW] = React.useState(1280);
  const [dragging, setDragging] = React.useState(false);
  const isDraggingRef = React.useRef(false);
  const [near, setNear] = React.useState<WorkspaceCollapse>("none");
  const nearRef = React.useRef<WorkspaceCollapse>("none");
  const rect = React.useRef({ left: 0, width: 1280 });
  /**
   * The chat width as it stood before the current drag began. Collapsing must
   * come back to a width the composer actually fits in — never the dampened
   * rubber-band value, which sits *below* CHAT_MIN and would clip the composer.
   */
  const preDragWidth = React.useRef(DEFAULT);
  /** Which pane (if any) was collapsed when the current drag began. */
  const dragOrigin = React.useRef<WorkspaceCollapse>("none");
  /**
   * Where inside the divider the pointer went down, measured from the chat pane's
   * right edge. Holding this constant for the whole drag is what makes the rail
   * feel welded to the cursor: without it every drag begins by snapping the
   * divider's edge onto the pointer, so grabbing anywhere but the exact edge
   * produces a visible jump of up to the width of the hit area.
   */
  const grabOffset = React.useRef(0);

  // Keep a ref of collapsed for use inside endDrag without stale closure.
  const collapsedRef = React.useRef(collapsed);
  collapsedRef.current = collapsed;

  const onCollapsedChangeRef = React.useRef(onCollapsedChange);
  onCollapsedChangeRef.current = onCollapsedChange;

  const updateNear = React.useCallback((n: WorkspaceCollapse) => {
    nearRef.current = n;
    setNear(n);
  }, []);

  React.useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // Track container width so limits and collapse geometry stay responsive.
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setContainerW(el.clientWidth));
    ro.observe(el);
    setContainerW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Restore remembered layout for this session. A remembered width is honoured
  // only if the composer still fits in it; anything smaller is floored at the
  // usable minimum (the upper bound is applied by the responsive clamp below,
  // once the container has actually been measured).
  React.useEffect(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null");
      if (saved && typeof saved.width === "number" && Number.isFinite(saved.width)) {
        preferredWidth.current = Math.max(saved.width, CHAT_MIN);
        setWidth(preferredWidth.current);
      }
      if (saved?.collapsed === "chat" || saved?.collapsed === "preview") onCollapsedChange(saved.collapsed);
    } catch {
      /* ignore */
    }
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = (w: number | null, c: WorkspaceCollapse) => {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ width: w === null ? null : Math.round(w), collapsed: c }));
    } catch { /* The current layout is still usable without storage. */ }
  };
  React.useEffect(() => {
    if (restored && !dragging) persist(preferredWidth.current, collapsed);
  }, [collapsed, dragging, restored]);

  // Preview's comfortable minimum, scaled down on smaller viewports so both
  // panes always fit. Drives both the resize limit and the content freeze width.
  const previewMin = Math.min(PREVIEW_MIN, Math.max(280, containerW - CHAT_MIN - 80));
  const maxChat = Math.max(CHAT_MIN, containerW - previewMin - RAIL);
  const maxChatRef = React.useRef(maxChat);
  maxChatRef.current = maxChat;

  // Keep the width inside the valid range as the viewport changes, so the chat
  // can never end up narrower than the composer needs (or wider than the
  // preview's documented minimum allows) at any breakpoint.
  React.useEffect(() => {
    if (dragging) return;
    setWidth((w) => {
      const n = clamp(preferredWidth.current ?? defaultWidth(containerW), CHAT_MIN, maxChat);
      return n === w ? w : n;
    });
  }, [maxChat, containerW, dragging]);

  const applyFromCursor = React.useCallback((clientX: number) => {
    // `x` is the chat width the cursor is asking for, with the grab point held —
    // not the raw pointer position. Every threshold below is therefore a width.
    const x = clientX - rect.current.left - grabOffset.current;
    const pMin = Math.min(PREVIEW_MIN, Math.max(280, rect.current.width - CHAT_MIN - 80));
    const max = Math.max(CHAT_MIN, rect.current.width - pMin - RAIL);
    // The width a collapse should come back to: the user's own pre-drag width,
    // but only if the composer still fits in it — otherwise the usable minimum.
    const restoreW = clamp(preDragWidth.current, CHAT_MIN, max);

    // Track the cursor, rubber-banding outside the comfortable range.
    const follow = () => {
      onCollapsedChangeRef.current("none");
      if (x < CHAT_MIN) {
        setWidth(CHAT_MIN - (CHAT_MIN - x) * RESIST);
        updateNear("chat");
      } else if (x > max) {
        setWidth(max + (x - max) * RESIST);
        updateNear("preview");
      } else {
        setWidth(x);
        updateNear("none");
      }
    };

    /**
     * Dragging OUT of a collapsed pane gets NO hysteresis.
     *
     * COLLAPSE_BUFFER exists to make a collapse deliberate — you must keep
     * pulling past the minimum before the pane commits. Applied in reverse it
     * does the opposite of what it should: from a collapsed chat the divider
     * sits at x≈0, and the normal path below keeps it collapsed until x passes
     * CHAT_MIN - COLLAPSE_BUFFER. So the first 210px of the drag moved
     * nothing at all, and the handle read as dead — you could not drag the chat
     * back, only press the button.
     *
     * Once a drag begins on a collapsed pane the divider therefore follows the
     * cursor immediately, and only re-collapses if you take it back to the edge.
     */
    if (dragOrigin.current === "chat") {
      if (x <= EDGE) {
        onCollapsedChangeRef.current("chat");
        updateNear("none");
        return;
      }
      follow();
      return;
    }
    if (dragOrigin.current === "preview") {
      if (x >= rect.current.width - EDGE) {
        onCollapsedChangeRef.current("preview");
        updateNear("none");
        return;
      }
      follow();
      return;
    }

    // Normal drag from an expanded layout — the buffer applies.
    if (x < CHAT_MIN - COLLAPSE_BUFFER) {
      // Past the resistance zone → collapse the chat. Snap the stored width back
      // to a usable one now: while collapsed it is not rendered (chatW is 0), so
      // this is invisible, and it guarantees the restore is never clipped.
      onCollapsedChangeRef.current("chat");
      updateNear("none");
      setWidth(restoreW);
    } else if (x > max + COLLAPSE_BUFFER) {
      onCollapsedChangeRef.current("preview");
      updateNear("none");
      setWidth(restoreW);
    } else {
      follow();
    }
  }, [updateNear]);

  const endDrag = React.useCallback(() => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    setDragging(false);
    dragOrigin.current = "none";
    grabOffset.current = 0;
    const springNear = nearRef.current;
    updateNear("none");
    if (springNear === "chat") {
      // Released while resisting → spring back to the comfortable minimum.
      setWidth(CHAT_MIN);
      preferredWidth.current = CHAT_MIN;
      persist(CHAT_MIN, "none");
    } else if (springNear === "preview") {
      setWidth(maxChatRef.current);
      preferredWidth.current = maxChatRef.current;
      persist(maxChatRef.current, "none");
    } else {
      setWidth((w) => {
        preferredWidth.current = w;
        persist(w, collapsedRef.current);
        return w;
      });
    }
  }, [updateNear]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    const r = containerRef.current?.getBoundingClientRect();
    if (r) rect.current = { left: r.left, width: r.width };
    // Remember where the chat stood before this drag, so a collapse can restore
    // to the user's own width rather than to a rubber-band artefact.
    preDragWidth.current = clamp(width, CHAT_MIN, maxChat);
    // Whether this drag STARTED collapsed decides if the buffer applies at all.
    dragOrigin.current = collapsed;
    // Hold the grab point for the duration of the drag — see grabOffset.
    const chatNow = collapsed === "chat" ? 0 : collapsed === "preview" ? Math.max(0, (r?.width ?? 0) - RAIL) : width;
    grabOffset.current = e.clientX - (r?.left ?? 0) - chatNow;
    isDraggingRef.current = true;
    setDragging(true);
  };

  // Attach global window listeners during drag to ensure we never miss pointer moves or releases,
  // even across iframes, overlays, or window boundaries.
  React.useEffect(() => {
    if (!dragging) return;

    const handlePointerMove = (e: PointerEvent) => {
      applyFromCursor(e.clientX);
    };

    const handlePointerUp = (e?: PointerEvent) => {
      if (e) {
        try {
          if (
            separatorRef.current &&
            separatorRef.current.hasPointerCapture &&
            separatorRef.current.hasPointerCapture(e.pointerId)
          ) {
            separatorRef.current.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore
        }
      }
      endDrag();
    };

    const handleBlur = () => {
      endDrag();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        endDrag();
      }
    };

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [dragging, applyFromCursor, endDrag]);

  /**
   * The single restore path — used by both expand buttons and the keyboard. It
   * re-clamps into the currently valid range, so the chat always comes back wide
   * enough to show the whole composer (Send button, attachments, model selector)
   * and never needs a manual drag afterwards. Repeated collapse→restore cycles
   * are therefore idempotent: no drift.
   */
  const restore = React.useCallback(() => {
    setWidth((w) => {
      const n = clamp(w, CHAT_MIN, maxChat);
      persist(n, "none");
      return n;
    });
    onCollapsedChange("none");
  }, [maxChat, onCollapsedChange]);

  const reset = () => {
    const n = clamp(defaultWidth(containerW), CHAT_MIN, maxChat);
    preferredWidth.current = null;
    setWidth(n);
    onCollapsedChange("none");
    persist(null, "none");
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 64 : 24;
    if (collapsed !== "none") {
      restore();
      return;
    }
    setWidth((w) => {
      const n = clamp(w + (e.key === "ArrowRight" ? step : -step), CHAT_MIN, maxChat);
      preferredWidth.current = n;
      persist(n, "none");
      return n;
    });
  };

  const useTransition = !dragging || collapsed !== "none";
  // A collapsed preview stops RAIL short of the full width, so the divider is
  // still fully on-screen at the right edge rather than pushed out of the
  // container — the mirror of why a collapsed chat leaves it at x=0..RAIL.
  const chatW =
    collapsed === "chat" ? 0 : collapsed === "preview" ? Math.max(0, containerW - RAIL) : width;

  /**
   * Publish the chat width to the shell so the header's chat segment can track
   * the divider. Written imperatively rather than lifted into React state: state
   * would re-render BuilderView — and therefore the chat stream and the preview
   * iframe — on every pointer frame of a drag. As a plain style mutation the
   * cost is one `setProperty`, and the existing element-identity bail-out for
   * `left`/`right` survives.
   *
   * The preview tools retain space in the header when preview is collapsed.
   */
  React.useLayoutEffect(() => {
    const el = shellRef?.current;
    if (!el) return;
    el.style.setProperty("--chat-w", collapsed === "preview" ? `${width}px` : `${chatW}px`);
    // Mid-drag the header must NOT ease, or the controls visibly lag the divider.
    el.style.setProperty("--chat-anim", useTransition ? "200ms" : "0ms");
  }, [shellRef, chatW, width, collapsed, useTransition]);

  return (
    <div
      ref={containerRef}
      style={{ ["--preview-min" as string]: `${previewMin}px` }}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row"
    >
      {/* Chat / history */}
      <div
        id="builder-chat"
        inert={desktop && collapsed === "chat"}
        style={{ ["--chat-w" as string]: `${chatW}px` }}
        className={cn(
          "min-h-0 min-w-0 overflow-hidden",
          mobileTab === "chat" ? "flex flex-1" : "hidden",
          "lg:flex lg:w-[var(--chat-w)] lg:flex-none",
          useTransition && "motion-safe:lg:transition-[width] lg:duration-200 lg:ease-out",
        )}
      >
        {/* Freeze the chat's internal layout at its usable minimum so it never
            wraps into narrow columns — below CHAT_MIN the pane clips/slides it. */}
        <div className="size-full min-w-0 lg:min-w-[320px]">{left}</div>
      </div>

      {/* Divider */}
      <div
        ref={separatorRef}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panels"
        aria-controls="builder-chat"
        aria-valuemin={0}
        aria-valuemax={containerW}
        aria-valuenow={Math.round(chatW)}
        tabIndex={0}
        data-dragging={dragging || undefined}
        data-near={near !== "none" ? "true" : undefined}
        onPointerDown={onPointerDown}
        onLostPointerCapture={() => {
          if (isDraggingRef.current) endDrag();
        }}
        onDoubleClick={reset}
        onKeyDown={onKeyDown}
        className="group relative hidden w-px flex-none cursor-col-resize touch-none focus-visible:outline-none lg:block"
      >
        {/* Hit area — widens the visual divider to a 17px target. It is the only child
            that takes pointer events, so hovering ANYWHERE across that span puts
            the whole divider into its hover state. */}
        <span className="absolute inset-y-0 -left-2 -right-2 z-10" />

        {/* The divider line. Centred in the rail, full height, drawn in every
            state — collapsed, expanded, dragging — so the split always reads as
            one continuous vertical divider. Hover steps it up one border token,
            which is the system's hover language (§22: hover strengthens the
            border by one step). */}
        <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line transition-colors duration-150 group-hover:bg-line-strong group-focus-visible:bg-line-strong group-data-[dragging=true]:bg-line-strong" />

        {/* Accent line on hover / focus / drag — the existing brand accent, no
            new colour. */}
        <span className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-brand opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[dragging=true]:opacity-100" />

        {/* Grip — centred on the line in EVERY state. No edge-dependent shifting:
            the rail guarantees it is always clear of the workspace edge, so it
            can never be half-clipped and never looks off-centre. */}
        <span className="pointer-events-none absolute left-1/2 top-1/2 h-9 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[dragging=true]:opacity-100 group-data-[near=true]:opacity-100" />
      </div>

      {/* Preview / code. The chat's own restore control lives in the builder
          header now (it is the chat pane's header segment), so there is no
          floating "Show chat" button here any more — it used to land directly on
          top of the collapsed divider and steal its clicks. */}
      <div inert={desktop && collapsed === "preview"} className={cn("relative min-h-0 min-w-0 flex-1 overflow-hidden", mobileTab === "preview" ? "flex" : "hidden lg:flex")}>
        {right}
      </div>

      {/* Restore preview when it is collapsed (chat occupies the workspace).
          Held clear of the divider's inward-shifted hit area so the button and
          the drag handle coexist instead of competing for the same 20px. */}
      {collapsed === "preview" && (
        <Tooltip label="Expand preview">
          <button
            type="button"
            aria-label="Expand preview"
            onClick={restore}
            className="absolute right-6 top-3 z-20 hidden size-9 place-items-center rounded-md border border-line bg-surface-1 text-fg-muted shadow-card transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand lg:grid"
          >
            <PanelRightOpen className="size-4" />
          </button>
        </Tooltip>
      )}

      {/* Drag overlay keeps the pointer on the divider across the iframe */}
      {dragging && <div className="absolute inset-0 z-40 cursor-col-resize select-none" />}
    </div>
  );
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}
