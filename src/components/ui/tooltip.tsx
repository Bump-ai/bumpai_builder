"use client";

import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cn } from "@/lib/utils";

const TooltipProvider = TooltipPrimitive.Provider;
const TooltipRoot = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 6, collisionPadding = 8, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      // Radix already flips/shifts to stay on screen; the padding keeps the
      // tooltip from ever sitting flush against a viewport edge.
      collisionPadding={collisionPadding}
      className={cn(
        "z-50 max-w-xs origin-[var(--radix-tooltip-content-transform-origin)] rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-fg shadow-overlay",
        "data-[state=delayed-open]:animate-[scale-in_0.14s_ease-out] data-[state=instant-open]:animate-[scale-in_0.14s_ease-out] data-[state=closed]:animate-[scale-out_0.1s_ease-in]",
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = "TooltipContent";

/** Convenience wrapper: <Tooltip label="…"><button/></Tooltip>. */
function Tooltip({
  label,
  children,
  side = "top",
  delayDuration = 300,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  delayDuration?: number;
}) {
  if (!label) return <>{children}</>;
  return (
    <TooltipRoot delayDuration={delayDuration}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </TooltipRoot>
  );
}

export { Tooltip, TooltipProvider, TooltipRoot, TooltipTrigger, TooltipContent };
