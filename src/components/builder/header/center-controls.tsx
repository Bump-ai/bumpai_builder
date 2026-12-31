"use client";

import { Check, ExternalLink, Monitor, Smartphone, Tablet } from "lucide-react";
import type { PreviewDevice } from "@/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { previewUrlForRoute } from "@/lib/builder-routes";
import { cn } from "@/lib/utils";
import { RouteBar } from "./route-bar";

const DEVICES: { value: PreviewDevice; label: string; icon: typeof Monitor }[] = [
  { value: "desktop", label: "Desktop", icon: Monitor },
  { value: "tablet", label: "Tablet", icon: Tablet },
  { value: "mobile", label: "Mobile", icon: Smartphone },
];

/** Controls for the active preview (device selector, URL route bar, external link). */
export function CenterControls({
  device,
  onDeviceChange,
  onRefresh,
  previewUrl,
  route,
  routes,
  hasGeneratedApp,
  onRouteChange,
  className,
}: {
  device: PreviewDevice;
  onDeviceChange: (d: PreviewDevice) => void;
  onRefresh: () => void;
  previewUrl?: string | null;
  route: string;
  routes: string[];
  hasGeneratedApp: boolean;
  onRouteChange: (route: string) => void;
  className?: string;
}) {
  const ActiveDeviceIcon = DEVICES.find((d) => d.value === device)?.icon ?? Monitor;
  const currentPreviewUrl = previewUrlForRoute(previewUrl, route);

  return (
    <div className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5", className)}>
      <DropdownMenu>
        <Tooltip label="Change device">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Change device"
              className="grid size-8 flex-none place-items-center rounded-md text-fg-subtle transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <ActiveDeviceIcon className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="center">
          {DEVICES.map((item) => {
            const Icon = item.icon;
            const active = item.value === device;
            return (
              <DropdownMenuItem
                key={item.value}
                onSelect={() => onDeviceChange(item.value)}
                className={cn(active && "font-semibold text-fg")}
              >
                <Icon />
                <span className="flex-1">{item.label}</span>
                {active && <Check className="ml-auto size-4 text-brand" />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <RouteBar
        route={route}
        routes={routes}
        hasGeneratedApp={hasGeneratedApp}
        onRouteChange={onRouteChange}
        onRefresh={onRefresh}
      />

      <Tooltip label="Open current route in new tab">
        {currentPreviewUrl ? (
          <a
            href={currentPreviewUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open current preview route in new tab"
            className="grid size-8 flex-none place-items-center rounded-md text-fg-subtle transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <ExternalLink className="size-4" />
          </a>
        ) : (
          <button
            type="button"
            disabled
            aria-label="Open current preview route in new tab"
            className="grid size-8 flex-none place-items-center rounded-md text-fg-disabled"
          >
            <ExternalLink className="size-4" />
          </button>
        )}
      </Tooltip>
    </div>
  );
}
