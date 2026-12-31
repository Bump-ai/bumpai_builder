import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const tagVariants = cva(
  "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
  {
    variants: {
      variant: {
        default: "border-line bg-surface-2 text-fg-muted",
        strong: "border-line-strong bg-surface-2 text-fg",
        brand: "border-transparent bg-brand-soft text-brand-text",
        danger: "border-transparent bg-danger-soft text-danger-text",
        outline: "border-line-strong bg-transparent text-fg-muted",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface TagProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof tagVariants> {}

/** Quiet metadata tag — the capsule replacement. Never a hue-filled pill. */
export function Tag({ className, variant, ...props }: TagProps) {
  return <span className={cn(tagVariants({ variant }), className)} {...props} />;
}
