"use client";

import * as React from "react";
import { Code2, Globe, Files, History, Layers, Lock, Menu, MessageCircle, PanelLeftClose, Share2, Upload, X } from "lucide-react";
import type { BuilderView, PreviewDevice, WorkspaceCredits } from "@/types";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusDot } from "@/components/ui/status-dot";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ProjectNameMenu } from "./project-name-menu";
import { BuilderOverflowMenu } from "./builder-overflow-menu";
import { CenterControls } from "./center-controls";
import { isBuilderMoreView } from "../builder-more";

const workspaceTabs = [
  { value: "preview", label: "Preview", tooltip: "Preview", icon: <Globe /> },
  { value: "files", label: "Files", tooltip: "Files", icon: <Files /> },
  { value: "code", label: "Code", tooltip: "Code", icon: <Code2 /> },
  { value: "more", label: "More", tooltip: "More", icon: <Layers /> },
];
const iconButton = "grid size-7 shrink-0 place-items-center rounded-full text-fg-muted hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-brand [&_svg]:size-4";

export function BuilderHeader({
  projectName, view, onViewChange, device, onDeviceChange, onRefresh,
  previewUrl, route, routes, hasGeneratedApp, onRouteChange, chatCollapsed, onToggleChat,
  onHistory, historyOpen, onClearChat, onRename, onMove, onDetails, onShare, onPublish,
  isPublished, canPublish = true, canEdit = true, canShare = true, runControlsRef,
  navigationDocked, navigationDrawerOpen, onShowNavigation, onOpenMore, credits, shopifyControl,
}: {
  projectName: string;
  view: BuilderView;
  onViewChange: (v: BuilderView) => void;
  device: PreviewDevice;
  onDeviceChange: (d: PreviewDevice) => void;
  onRefresh: () => void;
  previewUrl?: string | null;
  route: string;
  routes: string[];
  hasGeneratedApp: boolean;
  onRouteChange: (route: string) => void;
  chatCollapsed: boolean;
  onToggleChat: () => void;
  onHistory: () => void;
  historyOpen: boolean;
  onClearChat: () => void;
  onRename: () => void;
  onMove: () => void;
  onDetails: () => void;
  onShare: () => void;
  onPublish: () => void;
  isPublished: boolean;
  canPublish?: boolean;
  canEdit?: boolean;
  canShare?: boolean;
  runControlsRef?: React.Ref<HTMLDivElement>;
  navigationDocked: boolean;
  navigationDrawerOpen: boolean;
  onShowNavigation: () => void;
  onOpenMore: () => void;
  credits: WorkspaceCredits | null;
  shopifyControl?: React.ReactNode;
}) {
  const more = isBuilderMoreView(view);
  const openSettings = () => onViewChange("settings");
  const tabsRef = React.useRef<HTMLDivElement>(null);
  return <header className="flex h-12 shrink-0 items-center bg-surface-1">
    <div className={cn("flex min-w-0 flex-1 items-center gap-0.5 lg:flex-none lg:w-[var(--chat-w,400px)] motion-safe:lg:transition-[width] lg:ease-out lg:[transition-duration:var(--chat-anim)]",
      chatCollapsed && "lg:w-auto")}>
      <Tooltip label="Show navigation">
        <button id="builder-navigation-toggle" type="button" aria-label="Show navigation" aria-expanded={navigationDrawerOpen}
          onClick={onShowNavigation} className={cn(iconButton, "ml-2", navigationDocked && "min-[1152px]:hidden")}><Menu /></button>
      </Tooltip>
      <div className={cn("flex min-w-0 flex-1 items-center px-2", chatCollapsed && "lg:hidden")}>
        <ProjectNameMenu onSettings={openSettings} projectName={projectName} onRename={onRename} onMove={onMove} onDetails={onDetails} canEdit={canEdit} credits={credits} />
        <div className="ml-auto flex shrink-0 items-center">
          <Tooltip label={historyOpen ? "Hide history" : "Show history"}>
            <button type="button" aria-label={historyOpen ? "Hide history" : "Show history"} aria-pressed={historyOpen}
              onClick={onHistory} className={cn(iconButton, "hidden lg:grid")}><History /></button>
          </Tooltip>
          <BuilderOverflowMenu onSettings={openSettings} onHistory={onHistory} onClearChat={onClearChat} canEdit={canEdit} />
          <Tooltip label="Collapse chat">
            <button id="builder-collapse-chat" type="button" aria-label="Collapse chat" aria-expanded={!chatCollapsed}
              onClick={onToggleChat} className={cn(iconButton, "hidden lg:grid")}><PanelLeftClose /></button>
          </Tooltip>
        </div>
      </div>
    </div>

    <div className="hidden min-w-0 flex-1 items-center gap-1.5 px-2 lg:flex">
      {chatCollapsed && <Tooltip label="Expand chat">
        <button id="builder-expand-chat" type="button" aria-label="Expand chat" aria-expanded={false} onClick={onToggleChat}
          className={cn(iconButton, "border border-line bg-surface-2")}><MessageCircle /></button>
      </Tooltip>}
      {runControlsRef ? <div ref={runControlsRef} className="flex min-w-0 flex-1" /> : <>
        <div ref={tabsRef} className="flex shrink-0"><SegmentedControl size="sm"
          className="shrink-0 rounded-full bg-canvas p-0.5 [&_[role=tab]]:h-7 [&_[role=tab]]:rounded-full [&_[role=tab]]:px-2 [&_[aria-selected=false]_span]:sr-only [&_[aria-selected=true]]:border-brand/40 [&_[aria-selected=true]]:bg-brand-soft [&_[aria-selected=true]]:text-brand-text"
          value={more ? "more" : view} options={workspaceTabs}
          onValueChange={value => value === "more" ? onOpenMore() : onViewChange(value as BuilderView)} /></div>
        <div className="flex min-w-0 flex-1 justify-center">
          {more && <span className="text-sm font-semibold">More</span>}
          {view === "preview" && <CenterControls device={device} onDeviceChange={onDeviceChange} onRefresh={onRefresh}
            previewUrl={previewUrl} route={route} routes={routes} hasGeneratedApp={hasGeneratedApp} onRouteChange={onRouteChange} />}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {more ? <>
            {chatCollapsed && <BuilderOverflowMenu onSettings={openSettings} onHistory={onHistory} onClearChat={onClearChat} canEdit={canEdit} />}
            <button type="button" aria-label="Close More" title="Close More"
              onClick={() => {
                onViewChange("preview");
                requestAnimationFrame(() => tabsRef.current?.querySelector<HTMLElement>('[role="tab"][aria-label="Preview"]')?.focus());
              }} className={cn(iconButton, "border border-line bg-surface-2")}><X /></button>
          </> : <>
          {isPublished && <span className="hidden items-center gap-1.5 px-1 text-xs font-medium text-fg 2xl:flex"><StatusDot tone="brand" pulse /> Live</span>}
          <Button variant="secondary" size="sm" aria-label="Share" onClick={onShare} disabled={!canShare} className="h-7 gap-1 rounded-full px-2 text-xs">
            <Share2 /><span className="hidden xl:inline">Share</span>
          </Button>
          {shopifyControl}
          <Button size="sm" aria-label="Publish" onClick={onPublish} disabled={!canPublish} className="h-7 gap-1 rounded-full px-2 text-xs">
            {canPublish ? <Upload /> : <Lock />}<span className="hidden xl:inline">Publish</span>
          </Button>
          </>}
        </div>
      </>}
    </div>
  </header>;
}
